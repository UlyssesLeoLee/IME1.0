//! Best-effort VERSIONINFO resource for `pime_tsf.dll` (Task 5 of the UI-hardening lane).
//!
//! The GNU toolchain (stable-x86_64-pc-windows-gnu) ships no `windres`, so the resource is compiled by the
//! Windows SDK `rc.exe` when the host has the Windows Kits installed (the lane host does). The compiled `.res`
//! is linked into the **cdylib only** (`cargo:rustc-cdylib-link-arg`): the test binaries need no version
//! resource. MSVC links the `.res` as it is; for GNU ld it is first wrapped into a COFF object.
//!
//! This is deliberately non-blocking: when no `rc.exe` is found (or it fails), the build succeeds without the
//! resource and only prints a warning — the version metadata is the one the installers stamp, not a build gate.
//!
//! rc.exe specifics learned on the lane host: it wants `/fo<path>` with no space between the option and the
//! path, Windows-style backslash paths, and the SDK headers through the `INCLUDE` environment variable.

use std::env;
use std::path::{Path, PathBuf};
use std::process::Command;

fn main() {
    println!("cargo:rerun-if-changed=version.rc");
    println!("cargo:rerun-if-changed=build.rs");

    let Some(rc) = find_rc() else {
        println!(
            "cargo:warning=pime-tsf: no Windows SDK rc.exe found — DLL is built without a VERSIONINFO resource"
        );
        return;
    };
    let out_dir = env::var_os("OUT_DIR").expect("OUT_DIR is set by cargo");
    let res = PathBuf::from(&out_dir).join("version.res");
    let script = PathBuf::from(env::var_os("CARGO_MANIFEST_DIR").expect("CARGO_MANIFEST_DIR is set"))
        .join("version.rc");

    // The Windows Kits root is the directory named `10` the rc.exe lives under:
    // .../Windows Kits/10/bin/<version>/x64/rc.exe — the headers are in .../Windows Kits/10/Include/<version>/.
    let include = kits_root(&rc)
        .map(|ten| {
            let version = version_dir(&rc);
            vec![
                ten.join("Include").join(&version).join("um"),
                ten.join("Include").join(&version).join("shared"),
            ]
        })
        .unwrap_or_default();
    let include = env::join_paths(include).unwrap_or_default();

    // Windows-style paths: rc.exe is a native tool and rejects forward-slash arguments here.
    let to_win = |p: &Path| p.to_string_lossy().replace('/', "\\");
    let status = Command::new(&rc)
        .arg("/nologo")
        // no space between /fo and the path: `rc /fo<path>` (the split form is rejected on this host)
        .arg(format!("/fo{}", to_win(&res)))
        .arg(to_win(&script))
        .env("INCLUDE", include)
        .status();
    match status {
        Ok(status) if status.success() && res.is_file() => {
            // MSVC link.exe takes the `.res` itself, and refuses the hand-made object below (LNK1235: it reads the
            // null symbol as a broken symbol table). Only GNU ld needs the wrapper.
            if env::var("CARGO_CFG_TARGET_ENV").as_deref() == Ok("msvc") {
                println!("cargo:rustc-cdylib-link-arg={}", res.display());
                return;
            }
            // GNU ld does not accept a raw `.res` ("file format not recognized") and the bytes of a `.res` are
            // NOT a PE resource directory (they carry per-entry size/header words the loader would misread).
            // `wrap_res_in_coff` therefore parses the `.res`, builds the resource directory tree (root → type 16
            // → name 1 → language → data entry) and emits the same shape `windres -O coff` produces: one `.rsrc`
            // section, a symbol table, and an ADDR32 relocation that turns the section-relative data offset into
            // the DataRVA the loader needs.
            let object = PathBuf::from(&out_dir).join("version.o");
            match wrap_res_in_coff(&res, &object) {
                Ok(()) => {
                    // Only the shipped DLL carries the resource; test binaries stay untouched.
                    println!("cargo:rustc-cdylib-link-arg={}", object.display());
                }
                Err(why) => println!(
                    "cargo:warning=pime-tsf: cannot wrap the version resource ({why}) — DLL is built without VERSIONINFO"
                ),
            }
        }
        other => println!(
            "cargo:warning=pime-tsf: rc.exe failed ({other:?}) — DLL is built without a VERSIONINFO resource"
        ),
    }
}

/// The offsets of the resource directory tree built from the `.res` (all relative to the section start):
/// root directory (offset 0) → type directory → name directory → data entry → resource data. Each directory is
/// a 16-byte header plus 8 bytes per entry; the data entry is 16 bytes.
const TYPE_DIR: u32 = 0x18;
const NAME_DIR: u32 = 0x30;
const DATA_ENTRY: u32 = 0x48;
const DATA_OFF: u32 = 0x58;

/// Parse a compiled `.res` (one VERSIONINFO entry) and wrap it into a minimal x86_64 COFF object whose single
/// `.rsrc` section is a proper PE resource directory tree.
fn wrap_res_in_coff(res: &Path, object: &Path) -> std::io::Result<()> {
    let bytes = std::fs::read(res)?;
    // Walk the .res entry list: [size u32][header_size u32][entry header][data]. The leading zero-size entry is
    // an alignment stub. Exactly one real entry is expected (the VERSIONINFO rc.exe compiled for us).
    let mut off = 0usize;
    let mut found: Option<(u16, u16, u16, Vec<u8>)> = None; // (type, name, language, data)
    while off + 8 <= bytes.len() {
        let size = u32::from_le_bytes(bytes[off..off + 4].try_into().unwrap()) as usize;
        let header = u32::from_le_bytes(bytes[off + 4..off + 8].try_into().unwrap()) as usize;
        if size == 0 {
            off += header.max(8);
            continue;
        }
        let data = bytes[off + header..off + header + size].to_vec();
        // type and name: an id is a u16 in the HIGH word of the u32 (the low word is 0xFFFF); a UTF-16 string
        // would carry a length instead — this resource uses ids only, as does the VERSIONINFO rc.exe compiles.
        let decode_id = |p: usize| -> u16 {
            let word = u32::from_le_bytes(bytes[p..p + 4].try_into().unwrap());
            if word & 0xFFFF == 0xFFFF {
                (word >> 16) as u16
            } else {
                0
            }
        };
        let (rtype, rname) = (decode_id(off + 8), decode_id(off + 12));
        // after [type][name]: pad/DataVersion (4), MemoryFlags (2), LanguageId (2), Version (4), Characteristics (4)
        let lang = u16::from_le_bytes(bytes[off + 22..off + 24].try_into().unwrap());
        found = Some((rtype, rname, lang, data));
        off = (off + header + size + 3) & !3;
    }
    let Some((rtype, rname, lang, data)) = found else {
        return Err(std::io::Error::other("no resource entry in the .res"));
    };
    let _ = (rtype, rname);
    let section_len = (DATA_OFF as usize + data.len() + 3) & !3;

    // The tree: root (type id 16) → type directory (name id 1) → name directory (language id) → data entry.
    let mut tree = vec![0u8; DATA_OFF as usize];
    // root directory header: Characteristics 0, TimeDateStamp 0, Major 0, Minor 0, NumNamed 0, NumId 1
    tree[0x0E..0x10].copy_from_slice(&1u16.to_le_bytes());
    // root entry 0: Name = type id, OffsetToDirectory = TYPE_DIR | 0x8000_0000
    tree[0x10..0x14].copy_from_slice(&(rtype as u32).to_le_bytes());
    tree[0x14..0x18].copy_from_slice(&(TYPE_DIR | 0x8000_0000).to_le_bytes());
    // type directory header
    tree[TYPE_DIR as usize + 0x0E..TYPE_DIR as usize + 0x10].copy_from_slice(&1u16.to_le_bytes());
    // type entry 0: Name = name id, OffsetToDirectory = NAME_DIR | 0x8000_0000
    tree[TYPE_DIR as usize + 0x10..TYPE_DIR as usize + 0x14]
        .copy_from_slice(&(rname as u32).to_le_bytes());
    tree[TYPE_DIR as usize + 0x14..TYPE_DIR as usize + 0x18]
        .copy_from_slice(&(NAME_DIR | 0x8000_0000).to_le_bytes());
    // name directory header
    tree[NAME_DIR as usize + 0x0E..NAME_DIR as usize + 0x10].copy_from_slice(&1u16.to_le_bytes());
    // name entry 0: Name = language id, OffsetToData = DATA_ENTRY (no directory bit)
    tree[NAME_DIR as usize + 0x10..NAME_DIR as usize + 0x14].copy_from_slice(&(lang as u32).to_le_bytes());
    tree[NAME_DIR as usize + 0x14..NAME_DIR as usize + 0x18].copy_from_slice(&DATA_ENTRY.to_le_bytes());
    // data entry: DataRVA (section-relative offset, relocated by the linker), Size, CodePage 1200, Reserved 0
    tree[DATA_ENTRY as usize..DATA_ENTRY as usize + 4].copy_from_slice(&DATA_OFF.to_le_bytes());
    tree[DATA_ENTRY as usize + 4..DATA_ENTRY as usize + 8]
        .copy_from_slice(&(data.len() as u32).to_le_bytes());
    tree[DATA_ENTRY as usize + 8..DATA_ENTRY as usize + 12].copy_from_slice(&1200u32.to_le_bytes());
    tree.extend_from_slice(&data);
    tree.resize(section_len, 0);

    // ---- COFF object: header, one section, one relocation, two symbols ----
    let mut out = Vec::with_capacity(60 + section_len + 10 + 36 + 4);
    out.extend_from_slice(&0x8664u16.to_le_bytes()); // Machine: AMD64
    out.extend_from_slice(&1u16.to_le_bytes()); // NumberOfSections
    out.extend_from_slice(&0u32.to_le_bytes()); // TimeDateStamp
    out.extend_from_slice(&((60 + section_len + 10) as u32).to_le_bytes()); // PointerToSymbolTable
    out.extend_from_slice(&2u32.to_le_bytes()); // NumberOfSymbols
    out.extend_from_slice(&0u16.to_le_bytes()); // SizeOfOptionalHeader
    out.extend_from_slice(&0u16.to_le_bytes()); // Characteristics
    // section header: ".rsrc", initialised + readable data
    out.extend_from_slice(b".rsrc\0\0\0");
    out.extend_from_slice(&0u32.to_le_bytes()); // VirtualSize
    out.extend_from_slice(&0u32.to_le_bytes()); // VirtualAddress
    out.extend_from_slice(&(section_len as u32).to_le_bytes()); // SizeOfRawData
    out.extend_from_slice(&60u32.to_le_bytes()); // PointerToRawData
    out.extend_from_slice(&((60 + section_len) as u32).to_le_bytes()); // PointerToRelocations
    out.extend_from_slice(&0u32.to_le_bytes()); // PointerToLinenumbers
    out.extend_from_slice(&1u16.to_le_bytes()); // NumberOfRelocations
    out.extend_from_slice(&0u16.to_le_bytes()); // NumberOfLinenumbers
    out.extend_from_slice(&0x4000_0040u32.to_le_bytes()); // Characteristics
    out.extend_from_slice(&tree);
    // one relocation: the DataRVA field (section offset DATA_ENTRY) against the section symbol,
    // IMAGE_REL_AMD64_ADDR32NB — the loader adds the image base, so the field must hold the section vaddr
    // plus the data offset without the base (exactly what windres emits for resource data entries).
    out.extend_from_slice(&DATA_ENTRY.to_le_bytes()); // VirtualAddress
    out.extend_from_slice(&1u32.to_le_bytes()); // SymbolTableIndex (the .rsrc section symbol)
    out.extend_from_slice(&0x0003u16.to_le_bytes()); // Type: ADDR32NB
    // symbol table: null symbol + the .rsrc section symbol
    let mut sym0 = [0u8; 18];
    sym0[16] = 2; // StorageClass: EXTERNAL for the undefined null symbol (keeps GNU ld quiet)
    out.extend_from_slice(&sym0);
    out.extend_from_slice(b".rsrc\0\0\0"); // name
    out.extend_from_slice(&0u32.to_le_bytes()); // Value
    out.extend_from_slice(&1u16.to_le_bytes()); // SectionNumber
    out.extend_from_slice(&0u16.to_le_bytes()); // Type
    out.push(3); // StorageClass: STATIC
    out.push(0); // NumberOfAuxSymbols
    // empty string table
    out.extend_from_slice(&4u32.to_le_bytes());
    std::fs::write(object, out)
}

/// The directory named `10` that contains `bin/<rc.exe>` (the Windows Kits root).
fn kits_root(rc: &Path) -> Option<&Path> {
    let mut dir = rc.parent();
    while let Some(p) = dir {
        if p.file_name().is_some_and(|n| n == "10") {
            return Some(p);
        }
        dir = p.parent();
    }
    None
}

/// The version subdirectory (e.g. `10.0.26100.0`) that goes with the found `rc.exe`.
fn version_dir(rc: &Path) -> String {
    // .../Windows Kits/10/bin/10.0.26100.0/x64/rc.exe -> 10.0.26100.0
    rc.parent()
        .and_then(|p| p.parent())
        .and_then(|p| p.file_name())
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default()
}

/// The `rc.exe` of the newest installed Windows 10/11 SDK, if any.
fn find_rc() -> Option<PathBuf> {
    let roots = [
        env::var_os("ProgramFiles(x86)").map(|p| PathBuf::from(p).join("Windows Kits\\10\\bin")),
        env::var_os("ProgramFiles").map(|p| PathBuf::from(p).join("Windows Kits\\10\\bin")),
    ];
    let mut best: Option<(u64, PathBuf)> = None;
    for root in roots.into_iter().flatten() {
        let Ok(versions) = std::fs::read_dir(&root) else {
            continue;
        };
        for version in versions.flatten() {
            let rc = version.path().join("x64\\rc.exe");
            if rc.is_file() {
                // Prefer the highest SDK version: sort by the directory name numerically when possible.
                let key = version
                    .file_name()
                    .to_string_lossy()
                    .split('.')
                    .filter_map(|part| part.parse::<u64>().ok())
                    .fold(0u64, |acc, part| acc.wrapping_mul(100_000).wrapping_add(part));
                if best.as_ref().is_none_or(|(k, _)| key > *k) {
                    best = Some((key, rc));
                }
            }
        }
    }
    best.map(|(_, rc)| rc)
}
