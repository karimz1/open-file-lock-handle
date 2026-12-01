//! Desktop package collection is separate from the six raw CLI artifacts.
use super::{Result, TARGETS, digest, version};
use std::{
    collections::BTreeMap,
    fs,
    io::Write,
    path::{Path, PathBuf},
};

/// Expected package extensions per OS. `darwin`'s `gz`/`sig` and `windows`'s
/// `sig` are updater artifacts created alongside the manual-install package
/// because `createUpdaterArtifacts` is enabled; Linux has none since no
/// AppImage target is built, so it falls back to a manual download link.
pub(super) fn extensions(os: &str) -> Result<&'static [&'static str]> {
    match os {
        "linux" => Ok(&["deb", "rpm", "gz"]),
        "darwin" => Ok(&["dmg", "gz", "sig"]),
        "windows" => Ok(&["exe", "sig", "zip"]),
        _ => Err("unsupported desktop OS".into()),
    }
}
pub(super) fn artifact(os: &str, arch: &str, extension: &str) -> String {
    match (os, extension) {
        ("windows", "sig") => format!("oflh-desktop.windows.{arch}-installer.exe.sig"),
        ("windows", "exe") => format!("oflh-desktop.windows.{arch}-installer.exe"),
        ("windows", "zip") => format!("oflh-desktop.windows.{arch}-portable.zip"),
        ("linux", "gz") => format!("oflh-desktop.linux.{arch}.tar.gz"),
        ("darwin", "gz") => format!("oflh-desktop.darwin.{arch}.app.tar.gz"),
        ("darwin", "sig") => format!("oflh-desktop.darwin.{arch}.app.tar.gz.sig"),
        _ => format!("oflh-desktop.{os}.{arch}.{extension}"),
    }
}
/// The updater manifest's URL must point at the installable updater package
/// (the NSIS/MSI installer on Windows, the `.app.tar.gz` on macOS), never at
/// the `.sig` file or, on macOS, the human-facing `.dmg`.
pub(super) fn updater_payload_extension(os: &str) -> Option<&'static str> {
    match os {
        "windows" => Some("exe"),
        "darwin" => Some("gz"),
        _ => None,
    }
}
/// Tauri runs bundle_dmg.sh inside `bundle/macos` and only moves the finished
/// image to `bundle/dmg`. Any DMG still next to the `.app` is a scratch or
/// unmoved image from a failed attempt, never the package to publish.
fn is_dmg_scratch(directory: &Path) -> bool {
    directory.file_name().is_some_and(|name| name == "macos")
}
fn collect(
    directory: &Path,
    found: &mut BTreeMap<String, PathBuf>,
    allowed: &[&str],
) -> Result<()> {
    for entry in fs::read_dir(directory)? {
        let entry = entry?;
        let path = entry.path();
        if entry.file_type()?.is_dir() {
            // The DMG contains this application bundle; it is not a second package.
            if path.extension().is_none_or(|extension| extension != "app") {
                collect(&path, found, allowed)?;
            }
        } else if entry.file_type()?.is_file() {
            let Some(extension) = path.extension().and_then(|value| value.to_str()) else {
                continue;
            };
            if extension == "dmg" && is_dmg_scratch(directory) {
                continue;
            }
            if allowed.contains(&extension)
                && found.insert(extension.into(), path.clone()).is_some()
            {
                return Err(format!("multiple desktop packages with extension {extension}").into());
            }
        }
    }
    Ok(())
}
pub(super) fn package(
    directory: &Path,
    binary: &Path,
    output: &Path,
    tag: &str,
    os: &str,
    arch: &str,
) -> Result<()> {
    version(tag)?;
    if !TARGETS.contains(&(os, arch)) {
        return Err("unsupported desktop target".into());
    }
    if !binary.is_file() || binary.metadata()?.len() == 0 {
        return Err("missing tested desktop executable".into());
    }
    let allowed = extensions(os)?;
    let mut found = BTreeMap::new();
    let installers: Vec<_> = allowed
        .iter()
        .copied()
        .filter(|extension| !matches!((os, *extension), ("linux", "gz") | ("windows", "zip")))
        .collect();
    collect(directory, &mut found, &installers)?;
    if found.len() != installers.len() {
        return Err("missing native desktop installer".into());
    }
    fs::create_dir_all(output)?;
    let receipt_name = format!("oflh-desktop-{os}-{arch}.manifest");
    let mut receipt = format!("version {tag}\nbinary {}\n", digest(binary)?);
    for extension in allowed {
        let name = artifact(os, arch, extension);
        let destination = output.join(&name);
        if destination.exists() {
            return Err("refusing to overwrite a collected desktop artifact".into());
        }
        if os == "linux" && *extension == "gz" {
            linux_archive(binary, &destination)?;
        } else if os == "windows" && *extension == "zip" {
            windows_portable_archive(binary, &destination)?;
        } else {
            let source = found.get(*extension).ok_or("missing desktop installer")?;
            if source.metadata()?.len() == 0 {
                return Err("empty desktop installer".into());
            }
            fs::copy(source, &destination)?;
        }
        receipt.push_str(&format!("{}  {name}\n", digest(&destination)?));
    }
    let mut file = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(output.join(receipt_name))?;
    file.write_all(receipt.as_bytes())?;
    Ok(())
}
const PORTABLE_README: &str = "OFLH Desktop for Windows (portable)

Extract this folder anywhere you can write, then run oflh-desktop.exe.
No installation and no administrator rights are needed to start the app.
Administrator permission is requested only if you confirm ending a protected process.

Settings, recent targets, and interface preferences are stored in the data folder
next to the executable. Keep that folder when you unpack a newer zip.

This build needs the Microsoft Edge WebView2 Runtime, which Windows 10 (April 2018
or later) and Windows 11 already include. If the app says the runtime is missing,
install it from:
https://developer.microsoft.com/microsoft-edge/webview2/

This package does not add Explorer context-menu entries or an uninstaller.
To remove it, delete the folder. Updates are manual: download a new zip and move
the data folder into it.

Choose the archive for your CPU: amd64 = x86-64; arm64 = AArch64.
ARM32 is not provided.
An open file is not proof of a lock. Stopping processes can lose unsaved work.
https://github.com/karimz1/open-file-lock-handle
";

fn zip_entry(
    zip: &mut zip::ZipWriter<fs::File>,
    name: &str,
    bytes: &[u8],
    unix_permissions: u32,
) -> Result<()> {
    use std::io::Write;
    let options = zip::write::SimpleFileOptions::default()
        .compression_method(zip::CompressionMethod::Deflated)
        .last_modified_time(zip::DateTime::DEFAULT)
        .unix_permissions(unix_permissions);
    zip.start_file(name, options)?;
    zip.write_all(bytes)?;
    Ok(())
}

/// Package an existing Windows desktop executable in the release portable layout.
pub(super) fn windows_portable_archive(binary: &Path, destination: &Path) -> Result<()> {
    let executable = fs::read(binary)?;
    if executable.is_empty() {
        return Err("empty desktop executable".into());
    }
    let file = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(destination)?;
    let mut zip = zip::ZipWriter::new(file);
    let repository = Path::new(env!("CARGO_MANIFEST_DIR")).join("..");
    let dir_options = zip::write::SimpleFileOptions::default()
        .last_modified_time(zip::DateTime::DEFAULT)
        .unix_permissions(0o755);
    zip.add_directory("oflh-desktop/data/", dir_options)?;
    zip_entry(
        &mut zip,
        "oflh-desktop/oflh-desktop.exe",
        &executable,
        0o755,
    )?;
    zip_entry(&mut zip, "oflh-desktop/portable", b"", 0o644)?;
    zip_entry(
        &mut zip,
        "oflh-desktop/LICENSE",
        &fs::read(repository.join("LICENSE"))?,
        0o644,
    )?;
    zip_entry(
        &mut zip,
        "oflh-desktop/icon.png",
        &fs::read(repository.join("crates/oflh-desktop/icons/128x128.png"))?,
        0o644,
    )?;
    zip_entry(
        &mut zip,
        "oflh-desktop/README.txt",
        PORTABLE_README.as_bytes(),
        0o644,
    )?;
    zip.finish()?;
    Ok(())
}

const ARCHIVE_README: &str = "OFLH Desktop for Linux

Run ./oflh-desktop from this directory in your graphical desktop session.
No administrator privileges or PATH changes are needed to launch it.

This archive includes the executable, license, and icon, but not system libraries.
Requires compatible glibc (built on Ubuntu 24.04), GTK 3, WebKitGTK 4.1,
libsoup 3 and their runtime dependencies.
On Arch Linux: sudo pacman -Syu webkit2gtk-4.1 gtk3
Alpine/musl and older incompatible glibc systems are not supported by this build.

Choose the archive for your CPU: amd64 = x86-64; arm64 = AArch64.
ARM32 is not provided. Updates are manual: download and extract a new archive.
An open file is not proof of a lock. Stopping processes can lose unsaved work.
https://github.com/karimz1/open-file-lock-handle
";

fn archive_entry(
    builder: &mut tar::Builder<flate2::write::GzEncoder<fs::File>>,
    name: &str,
    bytes: &[u8],
    mode: u32,
) -> Result<()> {
    let mut header = tar::Header::new_gnu();
    header.set_size(bytes.len() as u64);
    header.set_mode(mode);
    header.set_uid(0);
    header.set_gid(0);
    header.set_mtime(0);
    header.set_cksum();
    builder.append_data(&mut header, format!("oflh-desktop/{name}"), bytes)?;
    Ok(())
}
fn linux_archive(binary: &Path, destination: &Path) -> Result<()> {
    let file = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(destination)?;
    let encoder = flate2::GzBuilder::new()
        .mtime(0)
        .write(file, flate2::Compression::default());
    let mut builder = tar::Builder::new(encoder);
    archive_entry(&mut builder, "oflh-desktop", &fs::read(binary)?, 0o755)?;
    let repository = Path::new(env!("CARGO_MANIFEST_DIR")).join("..");
    archive_entry(
        &mut builder,
        "LICENSE",
        &fs::read(repository.join("LICENSE"))?,
        0o644,
    )?;
    archive_entry(
        &mut builder,
        "icon.png",
        &fs::read(repository.join("crates/oflh-desktop/icons/128x128.png"))?,
        0o644,
    )?;
    archive_entry(&mut builder, "README.txt", ARCHIVE_README.as_bytes(), 0o644)?;
    builder.into_inner()?.finish()?;
    Ok(())
}

pub(super) fn assemble(output: &Path, tag: &str) -> Result<()> {
    version(tag)?;
    let mut expected = BTreeMap::new();
    for (os, arch) in TARGETS {
        let receipt_name = format!("oflh-desktop-{os}-{arch}.manifest");
        let receipt = fs::read_to_string(output.join(&receipt_name))?;
        let mut lines = receipt.lines();
        if lines.next() != Some(format!("version {tag}").as_str()) {
            return Err("desktop artifact version mismatch".into());
        }
        let binary_hash = lines
            .next()
            .and_then(|line| line.strip_prefix("binary "))
            .ok_or("missing tested executable hash")?;
        if binary_hash.len() != 64 || !binary_hash.bytes().all(|byte| byte.is_ascii_hexdigit()) {
            return Err("invalid tested executable hash".into());
        }
        let mut recorded = BTreeMap::new();
        for line in lines {
            let (hash, name) = line.split_once("  ").ok_or("invalid desktop manifest")?;
            if recorded.insert(name.to_owned(), hash.to_owned()).is_some() {
                return Err("duplicate desktop manifest entry".into());
            }
        }
        let allowed = extensions(os)?;
        if recorded.len() != allowed.len() {
            return Err("unexpected desktop manifest entries".into());
        }
        for extension in allowed {
            let name = artifact(os, arch, extension);
            let actual = digest(&output.join(&name))?;
            if fs::metadata(output.join(&name))?.len() == 0 || recorded.get(&name) != Some(&actual)
            {
                return Err("desktop artifact checksum mismatch".into());
            }
            expected.insert(name, actual);
        }
        expected.insert(receipt_name.clone(), digest(&output.join(receipt_name))?);
    }
    for entry in fs::read_dir(output)? {
        let entry = entry?;
        let name = entry.file_name().to_string_lossy().into_owned();
        if name != "desktop-checksums.txt" && !expected.contains_key(&name) {
            return Err(format!("unexpected desktop artifact: {name}").into());
        }
    }
    let mut checksum = fs::File::create(output.join("desktop-checksums.txt"))?;
    for (name, hash) in expected {
        writeln!(checksum, "{hash}  {name}")?;
    }
    Ok(())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn assembly_requires_six_native_sets_and_rejects_tampering_and_extras() {
        let root =
            std::env::temp_dir().join(format!("oflh-desktop-packaging-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).unwrap();
        let binary = root.join("binary");
        fs::write(&binary, b"tested executable").unwrap();
        let output = root.join("dist");
        for (os, arch) in TARGETS {
            let bundle = root.join(format!("{os}-{arch}"));
            fs::create_dir_all(&bundle).unwrap();
            for extension in extensions(os).unwrap() {
                fs::write(
                    bundle.join(format!("installer.{extension}")),
                    b"native installer",
                )
                .unwrap();
            }
            package(&bundle, &binary, &output, "dev", os, arch).unwrap();
            assert!(package(&bundle, &binary, &output, "dev", os, arch).is_err());
        }
        assemble(&output, "dev").unwrap();
        assert!(assemble(&output, "v1.2.3").is_err());
        fs::write(output.join("unexpected"), b"bad").unwrap();
        assert!(assemble(&output, "dev").is_err());
        fs::remove_file(output.join("unexpected")).unwrap();
        fs::write(output.join(artifact("linux", "amd64", "gz")), b"modified").unwrap();
        assert!(assemble(&output, "dev").is_err());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn linux_archive_preserves_the_tested_executable_and_portable_metadata() {
        let root = std::env::temp_dir().join(format!("oflh-linux-archive-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).unwrap();
        let binary = root.join("binary");
        fs::write(&binary, b"exact tested executable").unwrap();
        let archive = root.join("app.tar.gz");
        linux_archive(&binary, &archive).unwrap();
        let second = root.join("second.tar.gz");
        linux_archive(&binary, &second).unwrap();
        assert_eq!(digest(&archive).unwrap(), digest(&second).unwrap());
        assert!(linux_archive(&binary, &archive).is_err());
        let mut reader = tar::Archive::new(flate2::read::GzDecoder::new(
            fs::File::open(&archive).unwrap(),
        ));
        let mut names = Vec::new();
        for entry in reader.entries().unwrap() {
            let mut entry = entry.unwrap();
            let name = entry.path().unwrap().into_owned();
            assert_eq!(entry.header().uid().unwrap(), 0);
            assert_eq!(entry.header().gid().unwrap(), 0);
            assert_eq!(entry.header().mtime().unwrap(), 0);
            if name == Path::new("oflh-desktop/oflh-desktop") {
                use std::io::Read;
                assert_eq!(entry.header().mode().unwrap(), 0o755);
                let mut bytes = Vec::new();
                entry.read_to_end(&mut bytes).unwrap();
                assert_eq!(bytes, fs::read(&binary).unwrap());
            }
            names.push(name);
        }
        assert_eq!(names.len(), 4);
        assert!(names.contains(&PathBuf::from("oflh-desktop/README.txt")));
        assert!(names.contains(&PathBuf::from("oflh-desktop/LICENSE")));
        assert!(names.contains(&PathBuf::from("oflh-desktop/icon.png")));
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn macos_packaging_ignores_scratch_images_left_by_a_failed_dmg_attempt() {
        // Tauri runs bundle_dmg.sh inside bundle/macos and only moves the finished
        // image to bundle/dmg. A failed first attempt leaves its read-write scratch
        // image (and possibly an unmoved DMG) next to the .app; the retry must still
        // collect exactly the finished DMG from bundle/dmg.
        let root = std::env::temp_dir().join(format!("oflh-dmg-retry-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let bundle = root.join("bundle");
        let macos = bundle.join("macos");
        let dmg = bundle.join("dmg");
        fs::create_dir_all(macos.join("OFLH Desktop.app/Contents/MacOS")).unwrap();
        fs::create_dir_all(&dmg).unwrap();
        fs::write(
            macos.join("OFLH Desktop.app/Contents/MacOS/oflh-desktop"),
            b"app",
        )
        .unwrap();
        fs::write(macos.join("OFLH Desktop.app.tar.gz"), b"updater archive").unwrap();
        fs::write(
            macos.join("OFLH Desktop.app.tar.gz.sig"),
            b"updater signature",
        )
        .unwrap();
        fs::write(macos.join("rw.4242.OFLH Desktop_0.9.0_x64.dmg"), b"scratch").unwrap();
        fs::write(macos.join("OFLH Desktop_0.9.0_x64.dmg"), b"unmoved").unwrap();
        fs::write(dmg.join("OFLH Desktop_0.9.0_x64.dmg"), b"finished image").unwrap();
        let binary = root.join("binary");
        fs::write(&binary, b"tested executable").unwrap();
        let output = root.join("dist");
        package(&bundle, &binary, &output, "dev", "darwin", "amd64").unwrap();
        assert_eq!(
            fs::read(output.join(artifact("darwin", "amd64", "dmg"))).unwrap(),
            b"finished image"
        );
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn windows_desktop_artifact_name_identifies_the_installer() {
        assert_eq!(
            artifact("windows", "amd64", "exe"),
            "oflh-desktop.windows.amd64-installer.exe"
        );
    }
    #[test]
    fn windows_portable_artifact_name_identifies_the_zip() {
        assert_eq!(
            artifact("windows", "amd64", "zip"),
            "oflh-desktop.windows.amd64-portable.zip"
        );
        assert_eq!(
            artifact("windows", "arm64", "zip"),
            "oflh-desktop.windows.arm64-portable.zip"
        );
    }

    #[test]
    fn windows_portable_archive_contains_the_tested_executable_and_marker() {
        use std::io::Read;
        let root = std::env::temp_dir().join(format!("oflh-win-portable-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).unwrap();
        let binary = root.join("binary");
        let archive = root.join("app.zip");
        assert!(windows_portable_archive(&binary, &archive).is_err());
        fs::write(&binary, b"").unwrap();
        assert!(windows_portable_archive(&binary, &archive).is_err());
        assert!(!archive.exists());
        fs::write(&binary, b"exact tested portable executable").unwrap();
        windows_portable_archive(&binary, &archive).unwrap();
        let second = root.join("second.zip");
        windows_portable_archive(&binary, &second).unwrap();
        assert_eq!(digest(&archive).unwrap(), digest(&second).unwrap());
        assert!(windows_portable_archive(&binary, &archive).is_err());
        let mut zip = zip::ZipArchive::new(fs::File::open(&archive).unwrap()).unwrap();
        let mut names = Vec::new();
        for index in 0..zip.len() {
            let mut entry = zip.by_index(index).unwrap();
            let name = entry.name().unwrap().into_owned();
            if name == "oflh-desktop/oflh-desktop.exe" {
                let mut bytes = Vec::new();
                entry.read_to_end(&mut bytes).unwrap();
                assert_eq!(bytes, fs::read(&binary).unwrap());
            }
            if name == "oflh-desktop/portable" {
                assert_eq!(entry.size(), 0);
            }
            names.push(name);
        }
        assert!(names.contains(&"oflh-desktop/oflh-desktop.exe".into()));
        assert!(names.contains(&"oflh-desktop/portable".into()));
        assert!(
            names.contains(&"oflh-desktop/data/".into())
                || names.contains(&"oflh-desktop/data".into())
        );
        assert!(names.contains(&"oflh-desktop/LICENSE".into()));
        assert!(names.contains(&"oflh-desktop/icon.png".into()));
        assert!(names.contains(&"oflh-desktop/README.txt".into()));
        let mut readme = String::new();
        zip.by_name("oflh-desktop/README.txt")
            .unwrap()
            .read_to_string(&mut readme)
            .unwrap();
        assert!(readme.contains("WebView2"));
        assert!(readme.contains("data folder"));
        assert!(readme.contains("No installation and no administrator rights"));
        fs::remove_dir_all(root).unwrap();
    }
}
