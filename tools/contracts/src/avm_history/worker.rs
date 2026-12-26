//! The operator supplies a separately pinned SDK parser. The bundle supplies data only.
use crate::{
    Problem, Result, digest, host, incomplete, input, invalid,
    project::{self, Files, io},
    wire,
};
use serde_json::{Value, json};
use std::{env, fs, path::PathBuf};

pub(super) struct Parser {
    bytes: Vec<u8>,
    pub identity: Value,
}

impl Parser {
    pub fn load() -> Result<Self> {
        let missing = || {
            Problem(5, "HISTORY_TOOL_MISSING",
            "Set WC_AVM_HISTORY_RUNNER and WC_AVM_HISTORY_RUNNER_SHA256 from the trusted SDK build".into())
        };
        let path = PathBuf::from(env::var_os("WC_AVM_HISTORY_RUNNER").ok_or_else(missing)?);
        if !path.is_absolute() {
            return Err(invalid(
                "Expected an absolute path for WC_AVM_HISTORY_RUNNER",
            ));
        }
        let expected = env::var("WC_AVM_HISTORY_RUNNER_SHA256").map_err(|_| missing())?;
        let bytes = input::read(&path, 128 * 1024 * 1024)?;
        if bytes.is_empty() || digest(&bytes) != expected {
            return Err(Problem(
                5,
                "HISTORY_TOOL_MISMATCH",
                "AVM history runner digest differs".into(),
            ));
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            if fs::symlink_metadata(&path)
                .map_err(io)?
                .permissions()
                .mode()
                & 0o111
                == 0
            {
                return Err(missing());
            }
        }
        let identity = json!({
            "sdk":"0.7.7", "rust":"1.98.0", "sdkChecksums":"c890867186550d75204867397b347033a115086970f6d960035c6e4883e252ff",
            "sourceSha256":digest(include_bytes!("../../adapters/acki/history.rs")),
            "builderSha256":digest(include_bytes!("../../adapters/acki/build-history.sh")),
            "runnerSha256":expected, "network":false
        });
        Ok(Self { bytes, identity })
    }

    pub fn check(&self, staged: &Files) -> Result<Value> {
        let dir = tempfile::tempdir().map_err(io)?;
        let build = dir.path().join("input");
        let work = dir.path().join("output");
        fs::create_dir(&work).map_err(io)?;
        for (path, data) in staged {
            if !matches!(path.strip_prefix("review/"), Some(name) if !name.is_empty() && !name.contains(['/', '\\']) && name != "." && name != "..")
            {
                return Err(incomplete("Unexpected SDK input path"));
            }
            project::put(&build, path, data)?;
        }

        // Copy the verified bytes. Do not reopen an operator path after checking its digest.
        let runner = dir.path().join("runner");
        fs::write(&runner, &self.bytes).map_err(io)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&runner, fs::Permissions::from_mode(0o500)).map_err(io)?;
        }
        let log = tempfile::NamedTempFile::new().map_err(io)?;
        let status = host::isolated(&work, &build, &log, host::Isolation::History)?
            .arg("--ro-bind")
            .arg(runner)
            .args([
                "/runner",
                "--setenv",
                "WC_HISTORY_INPUT",
                "/build",
                "--setenv",
                "WC_REPORT",
                "/work/history.json",
                "/runner",
                "--exact",
                "wc::wc_event_membership",
                "--test-threads=1",
            ])
            .status()
            .map_err(io)?;
        if !status.success() {
            return Err(Problem(
                5,
                "HISTORY_WORKER_FAILED",
                format!("Isolated SDK verification failed ({status})"),
            ));
        }
        if fs::read_dir(&work).map_err(io)?.count() != 1 {
            return Err(incomplete("Expected one SDK report"));
        }
        let report = work.join("history.json");
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            let info = fs::symlink_metadata(&report).map_err(io)?;
            if info.nlink() != 1 || info.mode() & 0o111 != 0 {
                return Err(incomplete("Expected a single non-executable SDK report"));
            }
        }
        let history = wire::read(&report)?;
        if ["sourceSha256", "builderSha256"]
            .iter()
            .any(|k| history["reader"][k] != self.identity[k])
        {
            return Err(Problem(
                5,
                "HISTORY_TOOL_MISMATCH",
                "Rebuild the parser with this driver’s SDK adapter".into(),
            ));
        }
        Ok(history)
    }
}
