//! Each removal command owns a channel. Events describe one selected target,
//! never individual files, so the cost stays bounded even for huge trees.
use serde::Serialize;

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Stage {
    Checking,
    Measuring,
    Removing,
    Pruning,
    Truncating,
    Verifying,
    Succeeded,
    Failed,
}

#[derive(Serialize)]
pub(crate) struct Update {
    path: String,
    stage: Stage,
}

pub(crate) type Progress = tauri::ipc::Channel<Update>;

impl Stage {
    pub(crate) fn finished(success: bool) -> Self {
        if success {
            Self::Succeeded
        } else {
            Self::Failed
        }
    }

    pub(crate) fn report(self, progress: &Progress, path: &str) {
        // A disconnected window must not interrupt filesystem operations.
        let _ = progress.send(Update {
            path: path.into(),
            stage: self,
        });
    }
}

#[cfg(test)]
pub(crate) fn silent() -> Progress {
    Progress::new(|_| Ok(()))
}
