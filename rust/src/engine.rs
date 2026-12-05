use crate::{audio, store::Settings};
use anyhow::{Result, bail};
use crossbeam_channel::{Receiver, Sender};
use serde_json::{Value, json};
use std::{
    io::{BufRead, BufReader, Write},
    path::PathBuf,
    process::{Child, ChildStdin, Command, Stdio},
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    thread,
    time::{Duration, Instant},
};
#[cfg(feature = "speech")]
use {crate::audio::RATE, anyhow::Context, std::io::Read};

pub fn model_dir() -> PathBuf {
    std::env::var_os("VOXTUX_MODELS")
        .map(PathBuf::from)
        .unwrap_or_else(|| "/models/parakeet-v3".into())
}
pub fn available(settings: &Settings) -> bool {
    if settings.speech_model == "parakeet-v3" {
        [
            "encoder.int8.onnx",
            "decoder.int8.onnx",
            "joiner.int8.onnx",
            "tokens.txt",
        ]
        .iter()
        .all(|f| model_dir().join(f).is_file())
    } else {
        PathBuf::from(
            std::env::var("WHISPER_MODEL").unwrap_or_else(|_| "/models/ggml-base.bin".into()),
        )
        .is_file()
    }
}

#[cfg(feature = "speech")]
pub fn worker() -> Result<()> {
    use sherpa_onnx::{OfflineRecognizer, OfflineRecognizerConfig, OfflineTransducerModelConfig};
    let dir = model_dir();
    let mut config = OfflineRecognizerConfig::default();
    config.model_config.transducer = OfflineTransducerModelConfig {
        encoder: Some(dir.join("encoder.int8.onnx").to_string_lossy().into_owned()),
        decoder: Some(dir.join("decoder.int8.onnx").to_string_lossy().into_owned()),
        joiner: Some(dir.join("joiner.int8.onnx").to_string_lossy().into_owned()),
    };
    config.model_config.tokens = Some(dir.join("tokens.txt").to_string_lossy().into_owned());
    config.model_config.model_type = Some("nemo_transducer".into());
    config.model_config.num_threads = 4;
    config.model_config.provider = Some("cpu".into());
    config.decoding_method = Some("greedy_search".into());
    let recognizer = OfflineRecognizer::create(&config).context("Could not load Parakeet V3")?;
    let mut stdout = std::io::stdout().lock();
    writeln!(stdout, "{}", json!({"ready":true,"protocol":1}))?;
    stdout.flush()?;
    let mut input = BufReader::new(std::io::stdin().lock());
    loop {
        let mut header = String::new();
        if input.by_ref().take(4097).read_line(&mut header)? == 0 {
            break;
        }
        if header.len() > 4096 || !header.ends_with('\n') {
            bail!("Invalid speech request.");
        }
        let request: Value = serde_json::from_str(&header)?;
        let size = request["bytes"].as_u64().context("Missing audio length")? as usize;
        if !(44..=audio::MAX_SAMPLES * 2 + 1024 * 1024).contains(&size) {
            bail!("Invalid audio length");
        }
        let mut wav = vec![0; size];
        input.read_exact(&mut wav)?;
        let result = (|| -> Result<String> {
            let mut samples = audio::read_wav(&wav)?;
            if samples.is_empty() || audio::rms(&samples) < 0.00015 {
                return Ok(String::new());
            }
            let peak = samples.iter().fold(0.0f32, |a, x| a.max(x.abs()));
            if peak > 0.00015 && peak < 0.8 {
                for x in &mut samples {
                    *x *= 0.8 / peak;
                }
            }
            let mut phrases = audio::Phrases::default();
            phrases.push(&samples);
            let mut parts = vec![];
            while let Some(part) = phrases.take_ready() {
                parts.push(part);
            }
            if !phrases.tail.is_empty() {
                parts.push(phrases.tail);
            }
            let mut text = vec![];
            for part in parts {
                if audio::rms(&part) < 0.00015 {
                    continue;
                }
                let stream = recognizer.create_stream();
                stream.accept_waveform(RATE as i32, &part);
                recognizer.decode(&stream);
                text.push(
                    stream
                        .get_result()
                        .context("Missing recognition result")?
                        .text,
                );
            }
            Ok(text
                .join(" ")
                .split_whitespace()
                .collect::<Vec<_>>()
                .join(" "))
        })();
        let response = match result {
            Ok(text) => json!({"id":request["id"],"text":text}),
            Err(e) => json!({"id":request["id"],"error":e.to_string()}),
        };
        writeln!(stdout, "{response}")?;
        stdout.flush()?;
    }
    Ok(())
}
#[cfg(not(feature = "speech"))]
pub fn worker() -> Result<()> {
    bail!("Build with the speech feature.")
}

struct Worker {
    child: Child,
    input: ChildStdin,
    output: Receiver<Value>,
}
impl Worker {
    fn start(cancel: &Arc<AtomicBool>) -> Result<Self> {
        let mut child = Command::new(std::env::current_exe()?)
            .arg("--engine")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::inherit())
            .spawn()?;
        let input = child.stdin.take().unwrap();
        let stdout = child.stdout.take().unwrap();
        let (tx, output) = crossbeam_channel::unbounded();
        thread::spawn(move || {
            for line in BufReader::new(stdout).lines() {
                let Ok(line) = line else {
                    break;
                };
                let Ok(value) = serde_json::from_str(&line) else {
                    break;
                };
                if tx.send(value).is_err() {
                    break;
                }
            }
        });
        let worker = Self {
            child,
            input,
            output,
        };
        let ready = worker.receive(Duration::from_secs(60), cancel)?;
        if ready["ready"] != true {
            bail!("Invalid speech startup response");
        }
        Ok(worker)
    }
    fn receive(&self, timeout: Duration, cancel: &AtomicBool) -> Result<Value> {
        let deadline = Instant::now() + timeout;
        loop {
            if cancel.load(Ordering::Relaxed) {
                bail!("Cancelled");
            }
            if Instant::now() >= deadline {
                bail!("Speech recognition timed out");
            }
            match self.output.recv_timeout(Duration::from_millis(25)) {
                Ok(value) => return Ok(value),
                Err(crossbeam_channel::RecvTimeoutError::Timeout) => {}
                Err(_) => bail!("Parakeet stopped unexpectedly. Try recording again."),
            }
        }
    }
    fn recognize(
        &mut self,
        samples: &[f32],
        timeout: Duration,
        cancel: &AtomicBool,
    ) -> Result<String> {
        let audio = audio::wav(samples);
        let id = uuid::Uuid::new_v4().to_string();
        writeln!(self.input, "{}", json!({"id":id,"bytes":audio.len()}))?;
        self.input.write_all(&audio)?;
        self.input.flush()?;
        let response = self.receive(timeout, cancel)?;
        if response["id"] != id {
            bail!("Invalid speech response");
        }
        if let Some(error) = response["error"].as_str() {
            bail!("{error}");
        }
        Ok(response["text"].as_str().unwrap_or("").to_owned())
    }
}
impl Drop for Worker {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}
#[derive(Clone, Debug, PartialEq)]
pub enum Kind {
    Warm,
    Commit,
    Preview,
    Final,
    Import,
}
pub struct Job {
    pub cancel: Arc<AtomicBool>,
    pub epoch: u64,
    pub kind: Kind,
    pub settings: Settings,
    pub samples: Vec<f32>,
    pub revision: usize,
}
pub struct Decoded {
    pub epoch: u64,
    pub kind: Kind,
    pub revision: usize,
    pub result: Result<String>,
}
pub fn start(jobs: Receiver<Job>, results: Sender<Decoded>) {
    thread::spawn(move || {
        let mut worker = None;
        for job in jobs {
            let result = if job.cancel.load(Ordering::Relaxed) {
                Err(anyhow::anyhow!("Cancelled"))
            } else if job.kind == Kind::Warm {
                (|| -> Result<String> {
                    if job.settings.speech_model == "parakeet-v3" {
                        if worker.is_none() {
                            worker = Some(Worker::start(&job.cancel)?);
                        }
                    } else {
                        worker = None;
                    }
                    Ok(String::new())
                })()
            } else if job.samples.is_empty() || audio::rms(&job.samples) < 0.00015 {
                Ok(String::new())
            } else if job.settings.speech_model == "parakeet-v3" {
                (|| -> Result<String> {
                    if worker.is_none() {
                        worker = Some(Worker::start(&job.cancel)?);
                    }
                    worker.as_mut().unwrap().recognize(
                        &job.samples,
                        Duration::from_secs(if job.kind == Kind::Import { 600 } else { 30 }),
                        &job.cancel,
                    )
                })()
            } else {
                worker = None;
                let engine = std::env::var("WHISPER_ENGINE")
                    .unwrap_or_else(|_| "/usr/local/bin/whisper-cli".into());
                let model = std::env::var("WHISPER_MODEL")
                    .unwrap_or_else(|_| "/models/ggml-base.bin".into());
                crate::process::run(
                    &engine,
                    &[
                        "-m",
                        &model,
                        "-f",
                        "-",
                        "-l",
                        &job.settings.language,
                        "-t",
                        "4",
                        "-nt",
                        "-np",
                        "-of",
                        "voxtux",
                    ],
                    audio::wav(&job.samples),
                    Duration::from_secs(600),
                    Some(job.cancel.clone()),
                )
                .map(|b| {
                    String::from_utf8_lossy(&b)
                        .split_whitespace()
                        .collect::<Vec<_>>()
                        .join(" ")
                })
            };
            if result.is_err() {
                worker = None;
            }
            if results
                .send(Decoded {
                    epoch: job.epoch,
                    kind: job.kind,
                    revision: job.revision,
                    result,
                })
                .is_err()
            {
                break;
            }
        }
    });
}
