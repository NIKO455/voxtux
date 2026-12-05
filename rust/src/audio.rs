use anyhow::{Result, bail};

pub const RATE: usize = 16_000;
pub const MAX_SAMPLES: usize = 900 * RATE;
pub fn rms(samples: &[f32]) -> f32 {
    (samples.iter().map(|x| x * x).sum::<f32>() / samples.len().max(1) as f32).sqrt()
}
pub fn wav(samples: &[f32]) -> Vec<u8> {
    let mut data = Vec::with_capacity(44 + samples.len() * 2);
    data.extend(b"RIFF");
    data.extend((36 + samples.len() as u32 * 2).to_le_bytes());
    data.extend(b"WAVEfmt ");
    data.extend(16u32.to_le_bytes());
    data.extend(1u16.to_le_bytes());
    data.extend(1u16.to_le_bytes());
    data.extend((RATE as u32).to_le_bytes());
    data.extend((RATE as u32 * 2).to_le_bytes());
    data.extend(2u16.to_le_bytes());
    data.extend(16u16.to_le_bytes());
    data.extend(b"data");
    data.extend((samples.len() as u32 * 2).to_le_bytes());
    for sample in samples {
        data.extend(
            ((sample.clamp(-1.0, 1.0) * 32768.0).clamp(-32768.0, 32767.0) as i16).to_le_bytes(),
        );
    }
    data
}
pub fn read_wav(data: &[u8]) -> Result<Vec<f32>> {
    if data.len() < 44 || &data[..4] != b"RIFF" || &data[8..12] != b"WAVE" {
        bail!("Choose a WAV audio file.");
    }
    let mut pos = 12;
    let mut valid = false;
    let mut pcm = None;
    while pos + 8 <= data.len() {
        let size = u32::from_le_bytes(data[pos + 4..pos + 8].try_into()?) as usize;
        let end = pos
            .checked_add(8 + size)
            .ok_or_else(|| anyhow::anyhow!("Invalid WAV length"))?;
        if end > data.len() {
            bail!("Incomplete WAV audio.");
        }
        if &data[pos..pos + 4] == b"fmt " && size >= 16 {
            let f = &data[pos + 8..end];
            valid = f[..4] == [1, 0, 1, 0]
                && u32::from_le_bytes(f[4..8].try_into()?) == RATE as u32
                && f[14..16] == [16, 0];
        }
        if &data[pos..pos + 4] == b"data" {
            pcm = Some(&data[pos + 8..end]);
        }
        pos = end + size % 2;
    }
    let pcm = pcm.ok_or_else(|| anyhow::anyhow!("WAV audio contains no samples."))?;
    if !valid || pcm.len() % 2 != 0 {
        bail!("Use 16 kHz, mono, 16-bit PCM WAV audio.");
    }
    if pcm.len() / 2 > MAX_SAMPLES {
        bail!("Audio must be 15 minutes or shorter.");
    }
    Ok(pcm
        .as_chunks::<2>()
        .0
        .iter()
        .map(|x| i16::from_le_bytes([x[0], x[1]]) as f32 / 32768.0)
        .collect())
}

/// Completed phrases are decoded once. Every sample stays in exactly one phrase
/// or the unfinished tail; no preview is ever promoted to a completed result.
#[derive(Default)]
pub struct Phrases {
    pub tail: Vec<f32>,
    scanned: usize,
    last_voice: usize,
}
impl Phrases {
    pub fn push(&mut self, samples: &[f32]) {
        self.tail.extend(samples);
    }
    pub fn take_ready(&mut self) -> Option<Vec<f32>> {
        const FRAME: usize = RATE / 50;
        while self.scanned + FRAME <= self.tail.len() {
            let end = self.scanned + FRAME;
            if rms(&self.tail[self.scanned..end]) > 0.0005 {
                self.last_voice = end;
            }
            self.scanned = end;
            if self.last_voice > 0 && end >= RATE && end - self.last_voice >= RATE / 2 {
                return Some(self.split(self.last_voice + RATE / 5));
            }
        }
        if self.tail.len() >= 20 * RATE {
            let begin = 12 * RATE;
            let offset = self.tail[begin..20 * RATE]
                .as_chunks::<{ FRAME * 5 }>()
                .0
                .iter()
                .enumerate()
                .min_by(|a, b| rms(a.1).total_cmp(&rms(b.1)))
                .map(|(i, _)| i)
                .unwrap_or(0);
            return Some(self.split(begin + offset * FRAME * 5 + FRAME * 2));
        }
        None
    }
    fn split(&mut self, end: usize) -> Vec<f32> {
        let remaining = self.tail.split_off(end);
        let result = std::mem::replace(&mut self.tail, remaining);
        self.scanned = self.scanned.saturating_sub(end);
        self.last_voice = self.last_voice.saturating_sub(end);
        result
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn wav_round_trip_and_truncation() {
        let samples = vec![0.25; RATE];
        let data = wav(&samples);
        assert_eq!(read_wav(&data).unwrap(), samples);
        assert!(read_wav(&data[..data.len() - 1]).is_err());
        let mut stereo = data;
        stereo[22] = 2;
        assert!(read_wav(&stereo).is_err());
    }
    #[test]
    fn phrases_preserve_all_samples_in_order_and_wait_for_a_pause() {
        let input: Vec<_> = [vec![0.1; RATE * 2], vec![0.0; RATE], vec![0.2; RATE]].concat();
        let mut p = Phrases::default();
        let mut result = vec![];
        let mut completed = 0;
        for chunk in input.chunks(731) {
            p.push(chunk);
            while let Some(part) = p.take_ready() {
                completed += 1;
                result.extend(part);
            }
        }
        assert_eq!(completed, 1);
        result.extend(p.tail);
        assert_eq!(result, input);
    }
    #[test]
    fn long_speech_is_bounded_and_silence_has_no_false_phrase() {
        let mut p = Phrases::default();
        p.push(&vec![0.0; RATE]);
        assert!(p.take_ready().is_none());
        let input = vec![0.1; RATE * 55];
        p = Phrases::default();
        let mut result = vec![];
        for chunk in input.chunks(RATE / 10) {
            p.push(chunk);
            while let Some(part) = p.take_ready() {
                assert!(part.len() <= RATE * 20);
                result.extend(part);
            }
        }
        assert!(p.tail.len() < RATE * 20);
        result.extend(p.tail);
        assert_eq!(result, input);
    }
}
