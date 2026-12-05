use anyhow::{Context, Result, bail};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    fs::{self, OpenOptions},
    io::Write,
    os::unix::fs::{OpenOptionsExt, PermissionsExt},
    path::{Path, PathBuf},
};

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Settings {
    pub language: String,
    pub copy_on_complete: bool,
    pub auto_paste: bool,
    pub backend: String,
    pub speech_model: String,
    pub shortcut: Value,
    pub finish_on_left: bool,
}
impl Default for Settings {
    fn default() -> Self {
        Self {
            language: "auto".into(),
            copy_on_complete: true,
            auto_paste: true,
            backend: "bundled".into(),
            speech_model: "parakeet-v3".into(),
            shortcut: json!({"mode":"double-alt"}),
            finish_on_left: false,
        }
    }
}
impl Settings {
    pub fn patched(&self, patch: Value) -> Result<Self> {
        let mut value = serde_json::to_value(self)?;
        for (key, v) in patch.as_object().context("Invalid settings")? {
            if !value.as_object().unwrap().contains_key(key) {
                bail!("Unknown preference: {key}");
            }
            value[key] = v.clone();
        }
        // Both bundled models run directly in this Rust application's container.
        value["backend"] = json!("bundled");
        value["shortcut"] = crate::shortcuts::validate(&value["shortcut"])?;
        let next: Self = serde_json::from_value(value).context("Invalid preference value")?;
        if !["parakeet-v3", "whisper-base"].contains(&next.speech_model.as_str()) {
            bail!("Unsupported speech model.");
        }
        if ![
            "auto", "en", "ne", "hi", "es", "fr", "de", "ja", "zh", "pt", "ar",
        ]
        .contains(&next.language.as_str())
        {
            bail!("Unsupported language.");
        }
        if next.speech_model == "parakeet-v3" && next.language != "auto" {
            bail!(
                "Parakeet detects its supported languages automatically. Use Whisper for a language hint."
            );
        }
        Ok(next)
    }
    pub fn model_name(&self) -> &'static str {
        if self.speech_model == "parakeet-v3" {
            "Parakeet V3"
        } else {
            "Whisper Base"
        }
    }
}
pub struct Store {
    pub file: PathBuf,
    pub value: Value,
    pub settings: Settings,
}
pub fn atomic_write(path: &Path, bytes: &[u8]) -> Result<()> {
    let temp = path.with_extension(format!("tmp-{}", uuid::Uuid::new_v4()));
    let result = (|| -> Result<()> {
        let mut file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(&temp)?;
        file.write_all(bytes)?;
        file.sync_all()?;
        fs::rename(&temp, path)?;
        fs::File::open(path.parent().context("Missing parent directory")?)?.sync_all()?;
        Ok(())
    })();
    if result.is_err() {
        let _ = fs::remove_file(temp);
    }
    result
}
impl Store {
    pub fn open(dir: &Path) -> Result<Self> {
        if !dir.exists() {
            fs::create_dir_all(dir)?;
            fs::set_permissions(dir, fs::Permissions::from_mode(0o700))?;
        }
        let file = dir.join("history.json");
        let value = if file.exists() {
            serde_json::from_slice(&fs::read(&file)?)
                .context("History is unreadable. Its existing file was preserved.")?
        } else {
            json!({"version":1,"settings":Settings::default(),"entries":[]})
        };
        if value["version"] != 1 || !value["entries"].is_array() {
            bail!("History format is invalid. Its existing file was preserved.");
        }
        let settings: Settings = serde_json::from_value(value["settings"].clone())
            .context("Saved settings are invalid; history was preserved.")?;
        let settings = settings.patched(json!({}))?;
        Ok(Self {
            file,
            value,
            settings,
        })
    }
    fn write(&mut self, value: Value) -> Result<()> {
        atomic_write(&self.file, &serde_json::to_vec_pretty(&value)?)?;
        self.value = value;
        Ok(())
    }
    fn settings_value(&self, settings: &Settings) -> Result<Value> {
        let mut value = self.value["settings"].clone();
        for (key, item) in serde_json::to_value(settings)?.as_object().unwrap() {
            value[key] = item.clone();
        }
        Ok(value)
    }
    pub fn add(&mut self, entry: Value) -> Result<()> {
        let mut v = self.value.clone();
        v["entries"].as_array_mut().unwrap().insert(0, entry);
        v["settings"] = self.settings_value(&self.settings)?;
        self.write(v)
    }
    pub fn remove(&mut self, id: &str) -> Result<()> {
        let mut v = self.value.clone();
        v["entries"]
            .as_array_mut()
            .unwrap()
            .retain(|e| e["id"] != id);
        self.write(v)
    }
    pub fn save_settings(&mut self, settings: Settings) -> Result<()> {
        let mut v = self.value.clone();
        v["settings"] = self.settings_value(&settings)?;
        self.write(v)?;
        self.settings = settings;
        Ok(())
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn preserves_legacy_history_and_settings() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("history.json");
        let original = json!({"version":1,"settings":{"backend":"bundled","speechModel":"parakeet-v3","autoPaste":false,"shortcut":{"mode":"double-ctrl"},"futurePreference":42},"entries":[{"id":"existing","text":"नमस्ते world","extra":42}],"extra":"keep"});
        fs::write(&file, original.to_string()).unwrap();
        let mut store = Store::open(dir.path()).unwrap();
        assert!(!store.settings.auto_paste);
        store
            .save_settings(
                store
                    .settings
                    .patched(json!({"finishOnLeft":true}))
                    .unwrap(),
            )
            .unwrap();
        let again = Store::open(dir.path()).unwrap();
        assert_eq!(again.value["entries"], original["entries"]);
        assert_eq!(again.value["extra"], "keep");
        assert_eq!(again.value["settings"]["futurePreference"], 42);
        assert_eq!(
            fs::metadata(&file).unwrap().permissions().mode() & 0o777,
            0o600
        );
    }
    #[test]
    fn corrupted_history_is_never_overwritten() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("history.json");
        fs::write(&file, "broken").unwrap();
        assert!(Store::open(dir.path()).is_err());
        assert_eq!(fs::read_to_string(file).unwrap(), "broken");
    }
    #[test]
    fn rejects_invalid_settings() {
        let s = Settings::default();
        assert!(s.patched(json!({"language":"ne"})).is_err());
        assert!(s.patched(json!({"autoPaste":"yes"})).is_err());
        assert!(s.patched(json!({"speechModel":"other"})).is_err());
        assert!(
            s.patched(json!({"speechModel":"whisper-base","language":"ne"}))
                .is_ok()
        );
    }
}
