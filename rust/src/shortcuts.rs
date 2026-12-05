use anyhow::{Context, Result, bail};
use regex::Regex;
use serde_json::{Value, json};
use std::{fs, path::Path};

pub fn validate(value: &Value) -> Result<Value> {
    let mode = value["mode"].as_str().unwrap_or("");
    if ["double-alt", "double-ctrl"].contains(&mode) {
        return Ok(json!({"mode":mode}));
    }
    let message = "Choose Ctrl, Alt, or Super with a letter, number, Space, or F key.";
    let mods = value["modifiers"].as_array().context(message)?;
    let mut mods: Vec<&str> = mods
        .iter()
        .map(|v| v.as_str().context(message))
        .collect::<Result<_>>()?;
    let key = value["key"].as_str().context(message)?;
    if mode != "custom"
        || !mods.iter().any(|v| ["Ctrl", "Alt", "Super"].contains(v))
        || mods
            .iter()
            .any(|v| !["Ctrl", "Alt", "Super", "Shift"].contains(v))
        || !Regex::new(r"^(?:[a-z0-9]|space|F(?:[1-9]|1[0-2]))$")?.is_match(key)
    {
        bail!(message);
    }
    mods.sort();
    mods.dedup();
    Ok(json!({"mode":"custom","modifiers":mods,"key":key}))
}
pub fn label(value: &Value) -> String {
    match value["mode"].as_str() {
        Some("double-alt") => "Double tap Alt".into(),
        Some("double-ctrl") => "Double tap Ctrl".into(),
        _ => {
            let mut parts: Vec<String> = value["modifiers"]
                .as_array()
                .unwrap_or(&vec![])
                .iter()
                .filter_map(|v| v.as_str().map(String::from))
                .collect();
            let key = value["key"].as_str().unwrap_or("");
            parts.push(if key == "space" {
                "Space".into()
            } else {
                key.to_uppercase()
            });
            parts.join(" + ")
        }
    }
}
pub fn entries(source: &str) -> Result<Vec<String>> {
    let start = source
        .find('{')
        .context("Cannot read COSMIC shortcuts; existing shortcuts preserved.")?;
    let end = source
        .rfind('}')
        .filter(|i| *i >= start)
        .context("Invalid COSMIC shortcuts")?;
    let body = &source[start + 1..end];
    let mut result = vec![];
    let (mut depth, mut quote, mut escaped, mut comment, mut begin) = (0, false, false, false, 0);
    for (i, c) in body.char_indices() {
        if comment {
            if c == '\n' {
                comment = false;
            }
            continue;
        }
        if quote {
            if escaped {
                escaped = false;
            } else if c == '\\' {
                escaped = true;
            } else if c == '"' {
                quote = false;
            }
            continue;
        }
        if body[i..].starts_with("//") {
            comment = true;
            continue;
        }
        if c == '"' {
            quote = true;
        } else if "([{".contains(c) {
            depth += 1;
        } else if ")]}".contains(c) {
            depth -= 1;
        } else if c == ',' && depth == 0 {
            result.push(body[begin..i].trim().to_owned());
            begin = i + 1;
        }
        if depth < 0 {
            bail!("Invalid COSMIC shortcut map.");
        }
    }
    if depth != 0 || quote {
        bail!("Invalid COSMIC shortcut map.");
    }
    result.push(body[begin..].trim().to_owned());
    result.retain(|s| !s.is_empty());
    Ok(result)
}
fn identity(entry: &str) -> Option<(Vec<String>, String)> {
    let clean = Regex::new(r"//[^\n]*").ok()?.replace_all(entry, "");
    let re = Regex::new(r"modifiers\s*:\s*\[([^\]]*)\]").ok()?;
    let captures = re.captures(&clean)?;
    let mut mods: Vec<String> = captures[1]
        .split(',')
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from)
        .collect();
    mods.sort();
    let key = Regex::new(r#"\bkey\s*:\s*"([^"]*)""#)
        .ok()?
        .captures(&clean)
        .map(|c| c[1].to_owned())
        .unwrap_or_default();
    Some((mods, key))
}
pub fn apply(
    file: &Path,
    defaults: &Path,
    command: &str,
    shortcut: &Value,
) -> Result<Option<(String, String)>> {
    let original = if file.exists() {
        fs::read_to_string(file)?
    } else {
        "{}".into()
    };
    let current = entries(&original)?;
    let spawn = format!("Spawn({})", serde_json::to_string(command)?);
    let mut kept: Vec<String> = current
        .iter()
        .filter(|s| !(s.contains("description: Some(\"VoxTux dictation\")") && s.contains(&spawn)))
        .cloned()
        .collect();
    if shortcut["mode"] == "custom" {
        let shortcut = validate(shortcut)?;
        let mods = shortcut["modifiers"]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| v.as_str().unwrap())
            .collect::<Vec<_>>()
            .join(", ");
        let binding = format!(
            "(modifiers: [{mods}], key: {}, description: Some(\"VoxTux dictation\")): {spawn}",
            shortcut["key"]
        );
        let defaults = if defaults.exists() {
            entries(&fs::read_to_string(defaults)?)?
        } else {
            vec![]
        };
        if kept
            .iter()
            .chain(defaults.iter())
            .any(|s| identity(s) == identity(&binding))
        {
            bail!("That shortcut is already used by COSMIC. Choose another combination.");
        }
        kept.push(binding);
    }
    if kept == current {
        return Ok(None);
    }
    let next = format!(
        "{{\n{}\n}}\n",
        kept.iter()
            .map(|s| format!("    {s},"))
            .collect::<Vec<_>>()
            .join("\n")
    );
    fs::create_dir_all(file.parent().context("Invalid shortcut path")?)?;
    crate::store::atomic_write(file, next.as_bytes())?;
    Ok(Some((original, next)))
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn shortcut_validation() {
        assert!(validate(&json!({"mode":"custom","modifiers":["Shift"],"key":"a"})).is_err());
        assert_eq!(
            label(
                &validate(&json!({"mode":"custom","modifiers":["Super","Alt","Alt"],"key":"d"}))
                    .unwrap()
            ),
            "Alt + Super + D"
        );
    }
    #[test]
    fn cosmic_edits_are_scoped_and_conflicts_preserve_file() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("custom");
        let defaults = dir.path().join("defaults");
        let original =
            r#"{ (modifiers: [Super], key: "a", description: None): Spawn("other, (app)"), }"#;
        fs::write(&file, original).unwrap();
        let binding = json!({"mode":"custom","modifiers":["Super"],"key":"a"});
        assert!(apply(&file, &defaults, "voxtux --toggle", &binding).is_err());
        assert_eq!(fs::read_to_string(&file).unwrap(), original);
        apply(
            &file,
            &defaults,
            "voxtux --toggle",
            &json!({"mode":"custom","modifiers":["Super"],"key":"d"}),
        )
        .unwrap();
        apply(
            &file,
            &defaults,
            "voxtux --toggle",
            &json!({"mode":"double-alt"}),
        )
        .unwrap();
        assert_eq!(
            entries(&fs::read_to_string(file).unwrap()).unwrap(),
            entries(original).unwrap()
        );
    }
}
