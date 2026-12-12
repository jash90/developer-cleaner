//! Darwin getattrlistbulk returns length-prefixed records with 4-byte
//! attribute packing. Reject the entire attempt on unknown layouts or errors.
use super::*;
use libc::*;
use std::os::unix::{
    ffi::OsStrExt,
    fs::{MetadataExt, OpenOptionsExt},
    io::AsRawFd,
};
const COMMON: u32 = ATTR_CMN_RETURNED_ATTRS
    | ATTR_CMN_NAME
    | ATTR_CMN_DEVID
    | ATTR_CMN_OBJTYPE
    | ATTR_CMN_MODTIME
    | ATTR_CMN_FILEID;
const FILES: u32 = ATTR_FILE_LINKCOUNT | ATTR_FILE_ALLOCSIZE | ATTR_FILE_DATALENGTH;

fn word(b: &[u8], i: usize) -> Option<u32> {
    Some(u32::from_ne_bytes(b.get(i..i + 4)?.try_into().ok()?))
}
fn wide(b: &[u8], i: usize) -> Option<u64> {
    Some(u64::from_ne_bytes(b.get(i..i + 8)?.try_into().ok()?))
}

pub(super) fn tree(path: &Path, stop: StopCheck) -> Option<PartialScan> {
    let root = path.symlink_metadata().ok()?;
    if !root.is_dir() {
        return None;
    }
    let mut scan = PartialScan::default();
    scan.record(&root, true);
    let mut dirs = vec![path.to_owned()];
    let mut buffer = vec![0u64; 8192];
    let mut attrs = attrlist {
        bitmapcount: 5,
        reserved: 0,
        commonattr: COMMON,
        volattr: 0,
        dirattr: 0,
        fileattr: FILES,
        forkattr: 0,
    };
    while let Some(dir) = dirs.pop() {
        let fd = std::fs::OpenOptions::new()
            .read(true)
            .custom_flags(O_DIRECTORY | O_NOFOLLOW)
            .open(&dir)
            .ok()?;
        if fd.metadata().ok()?.dev() != root.dev() {
            return None;
        }
        loop {
            if stop() {
                return None;
            }
            // Both arguments are live writable allocations. The buffer is aligned
            // for Darwin and read only through bounds-checked native-endian slices.
            let count = unsafe {
                getattrlistbulk(
                    fd.as_raw_fd(),
                    std::ptr::addr_of_mut!(attrs).cast(),
                    buffer.as_mut_ptr().cast(),
                    std::mem::size_of_val(&buffer[..]),
                    0,
                )
            };
            if count < 0 {
                return None;
            }
            if count == 0 {
                break;
            }
            // u64 has no padding and all backing bytes were initialized.
            let mut bytes = unsafe {
                std::slice::from_raw_parts(buffer.as_ptr().cast::<u8>(), buffer.len() * 8)
            };
            for _ in 0..count {
                let len = word(bytes, 0)? as usize;
                let record = bytes.get(..len)?;
                bytes = bytes.get(len..)?;
                if word(record, 4)? != COMMON || u64::from(word(record, 32)?) != root.dev() {
                    return None;
                }
                let modified = wide(record, 40)? as i64;
                if modified >= 0 {
                    scan.newest = newer(scan.newest, Some(modified))
                }
                match word(record, 36)? {
                    1 if word(record, 16)? == FILES => {
                        scan.totals.add(FileFacts {
                            logical: wide(record, 76)?,
                            allocated: wide(record, 68)?,
                            link_count: word(record, 64)?.into(),
                            identity: (root.dev(), wide(record, 56)?),
                        });
                    }
                    2 => {
                        let start = 24 + word(record, 24)? as usize;
                        let name = record
                            .get(start..start + word(record, 28)? as usize)?
                            .strip_suffix(&[0])?;
                        if name.is_empty()
                            || name == b"."
                            || name == b".."
                            || name.contains(&b'/')
                            || name.contains(&0)
                        {
                            return None;
                        }
                        dirs.push(dir.join(std::ffi::OsStr::from_bytes(name)));
                    }
                    5 => {} // symbolic link
                    _ => return None,
                }
            }
        }
    }
    Some(scan)
}
#[test]
fn matches_walk_with_nested_files_and_links() {
    let temp = std::env::temp_dir().join(format!("dc-bulk-{}", std::process::id()));
    std::fs::create_dir(&temp).unwrap();
    std::fs::create_dir(temp.join("a")).unwrap();
    let p = temp.join("a/ż.txt");
    std::fs::write(&p, b"sample").unwrap();
    std::fs::hard_link(&p, temp.join("link")).unwrap();
    std::os::unix::fs::symlink(&p, temp.join("sym")).unwrap();
    std::fs::File::create(temp.join("sparse"))
        .unwrap()
        .set_len(1 << 24)
        .unwrap();
    let actual = tree(&temp, &|| false).map(PartialScan::finish);
    let expected = walk(&temp, true, false, &|| false).finish();
    std::fs::remove_dir_all(&temp).unwrap();
    assert_eq!(actual, Some(expected));
}
