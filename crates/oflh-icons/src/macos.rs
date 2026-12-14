//! macOS: the Finder icon NSWorkspace shows for an application or binary,
//! drawn into a 64x64 pixel bitmap and encoded as PNG.

use crate::Icon;
use objc2::AnyThread;
use objc2_app_kit::{
    NSBitmapImageFileType, NSBitmapImageRep, NSCompositingOperation, NSDeviceRGBColorSpace,
    NSGraphicsContext, NSWorkspace,
};
use objc2_foundation::{NSDictionary, NSPoint, NSRect, NSSize, NSString};
use std::path::{Component, Path, PathBuf};

/// Pixel size of the rendered icon. `NSImage::setSize` only changes the
/// logical size, so encoding `TIFFRepresentation` kept the full-resolution
/// representations (large on macOS 26), which can exceed `MAX_ICON_BYTES`.
const ICON_PIXELS: isize = 64;

pub(crate) fn icon(executable: &Path) -> Option<Icon> {
    // Prefer the enclosing .app bundle so the app icon, not a generic
    // "Unix executable" icon, is used for binaries inside Contents/MacOS.
    let target = bundle(executable).unwrap_or_else(|| executable.to_path_buf());
    let path = NSString::from_str(target.to_str()?);
    objc2::rc::autoreleasepool(|_| {
        let workspace = NSWorkspace::sharedWorkspace();
        let image = workspace.iconForFile(&path);
        // SAFETY: a null plane pointer lets AppKit allocate the pixel buffer,
        // which the returned representation owns.
        let bitmap = unsafe {
            NSBitmapImageRep::initWithBitmapDataPlanes_pixelsWide_pixelsHigh_bitsPerSample_samplesPerPixel_hasAlpha_isPlanar_colorSpaceName_bytesPerRow_bitsPerPixel(
                NSBitmapImageRep::alloc(),
                std::ptr::null_mut(),
                ICON_PIXELS,
                ICON_PIXELS,
                8,
                4,
                true,
                false,
                NSDeviceRGBColorSpace,
                0,
                0,
            )
        }?;
        let context = NSGraphicsContext::graphicsContextWithBitmapImageRep(&bitmap)?;
        let side = ICON_PIXELS as f64;
        let rect = NSRect::new(NSPoint::new(0.0, 0.0), NSSize::new(side, side));
        NSGraphicsContext::saveGraphicsState_class();
        NSGraphicsContext::setCurrentContext(Some(&context));
        image.drawInRect_fromRect_operation_fraction(
            rect,
            NSRect::ZERO,
            NSCompositingOperation::SourceOver,
            1.0,
        );
        NSGraphicsContext::restoreGraphicsState_class();
        // SAFETY: an empty properties dictionary is valid for PNG output.
        let png = unsafe {
            bitmap.representationUsingType_properties(
                NSBitmapImageFileType::PNG,
                &NSDictionary::new(),
            )
        }?;
        Some(Icon::png(png.to_vec()))
    })
}

fn bundle(executable: &Path) -> Option<PathBuf> {
    let mut path = PathBuf::new();
    for component in executable.components() {
        path.push(component);
        if let Component::Normal(name) = component
            && name.to_string_lossy().ends_with(".app")
        {
            return Some(path);
        }
    }
    None
}
