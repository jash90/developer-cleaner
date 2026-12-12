//! Cached measurements are for display only. Revalidate every removal on disk.
//! The index lives exactly as long as its watcher, so restarting never reuses
//! data from an interval during which changes could have gone unnoticed.
use crate::fs_size::{scan_until, DirScan, DirSize};
use crate::scan_cancel::StopCheck;
use notify::{RecursiveMode, Watcher};
use rusqlite::{params, Connection};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};

struct Store {
    db: Connection,
    generation: u64,
    measuring: std::collections::HashMap<String, u64>,
}

impl Store {
    fn new() -> rusqlite::Result<Self> {
        let db = Connection::open_in_memory()?;
        db.execute_batch(
            "CREATE TABLE sizes(path TEXT PRIMARY KEY, logical INTEGER, allocated INTEGER,
          reclaimable INTEGER, modified INTEGER, measured INTEGER)",
        )?;
        Ok(Self {
            db,
            generation: 0,
            measuring: Default::default(),
        })
    }

    fn invalidate(&mut self, paths: &[PathBuf]) {
        if paths.is_empty() || paths.len() > 256 {
            self.measuring.clear();
            let _ = self.db.execute("DELETE FROM sizes", []);
            return;
        }
        for path in paths {
            let Some(name) = path.to_str() else {
                self.measuring.clear();
                let _ = self.db.execute("DELETE FROM sizes", []);
                return;
            };
            self.measuring
                .retain(|key, _| !key.starts_with(name) && !name.starts_with(key));
            // Include both directions: a file inside the target or an ancestor
            // moved away. Prefix over-invalidation is harmless.
            let _ = self.db.execute(
                "DELETE FROM sizes WHERE instr(path,?1)=1 OR instr(?1,path)=1",
                [name],
            );
        }
    }

    fn get(&self, path: &str) -> Option<DirScan> {
        self.db
            .query_row(
                "SELECT logical,allocated,reclaimable,modified FROM sizes
          WHERE path=?1 AND unixepoch()-measured BETWEEN 0 AND 300",
                [path],
                |row| {
                    Ok(DirScan {
                        size: DirSize {
                            logical: row.get::<_, i64>(0)? as u64,
                            allocated: row.get::<_, i64>(1)? as u64,
                            reclaimable: row.get::<_, i64>(2)? as u64,
                        },
                        last_modified: row.get(3)?,
                    })
                },
            )
            .ok()
    }

    fn put(&self, path: &str, scan: DirScan) {
        let _ = self.db.execute(
            "INSERT OR REPLACE INTO sizes VALUES(?1,?2,?3,?4,?5,unixepoch())",
            params![
                path,
                scan.size.logical as i64,
                scan.size.allocated as i64,
                scan.size.reclaimable as i64,
                scan.last_modified
            ],
        );
    }
}

struct Watch {
    root: PathBuf,
    _watcher: notify::RecommendedWatcher,
    store: Arc<Mutex<Store>>,
}
static WATCH: OnceLock<Mutex<Option<Watch>>> = OnceLock::new();

pub struct Index(Arc<Mutex<Store>>);
impl Index {
    pub fn open(root: &Path, full: bool) -> Option<Self> {
        let root = root.canonicalize().ok()?;
        let mut current = WATCH.get_or_init(|| Mutex::new(None)).lock().ok()?;
        if !full {
            if let Some(w) = current.as_ref().filter(|w| w.root == root) {
                return Some(Self(w.store.clone()));
            }
        }
        let store = Arc::new(Mutex::new(Store::new().ok()?));
        let shared = store.clone();
        let mut watcher =
            notify::recommended_watcher(move |event: notify::Result<notify::Event>| {
                if let Ok(mut db) = shared.lock() {
                    match event {
                        Ok(e) if !e.need_rescan() && !e.paths.is_empty() => {
                            if !e.kind.is_access() {
                                db.invalidate(&e.paths);
                            }
                        }
                        _ => db.invalidate(&[]),
                    }
                }
            })
            .ok()?;
        watcher.watch(&root, RecursiveMode::Recursive).ok()?;
        *current = Some(Watch {
            root,
            _watcher: watcher,
            store: store.clone(),
        });
        Some(Self(store))
    }

    pub fn measure(&self, path: &Path, stop: StopCheck) -> (DirScan, bool) {
        let key = path
            .canonicalize()
            .ok()
            .and_then(|p| p.into_os_string().into_string().ok());
        let Some(key) = key else {
            return (scan_until(path, stop), false);
        };
        let generation = if let Ok(mut db) = self.0.lock() {
            if let Some(scan) = db.get(&key) {
                return (scan, true);
            }
            db.generation = db.generation.wrapping_add(1);
            let ticket = db.generation;
            db.measuring.insert(key.clone(), ticket);
            ticket
        } else {
            return (scan_until(path, stop), false);
        };
        let scan = scan_until(path, stop);
        if let Ok(mut db) = self.0.lock() {
            if db.measuring.get(&key) == Some(&generation) {
                db.measuring.remove(&key);
                if !stop() {
                    db.put(&key, scan)
                }
            }
        }
        (scan, false)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn invalidation_handles_nested_changes_renames_and_lost_events() {
        let mut db = Store::new().unwrap();
        for p in ["/project/node_modules", "/other", "/new/a"] {
            db.put(p, DirScan::default())
        }
        db.measuring.insert("/other".into(), 1);
        db.measuring.insert("/project/node_modules".into(), 2);
        db.invalidate(&["/project/node_modules/pkg/x".into(), "/new".into()]);
        assert_eq!(db.measuring.len(), 1);
        assert!(db.measuring.contains_key("/other"));
        assert!(db.get("/project/node_modules").is_none());
        assert!(db.get("/new/a").is_none());
        assert!(db.get("/other").is_some());
        db.invalidate(&[]);
        assert!(db.get("/other").is_none());
    }
}
