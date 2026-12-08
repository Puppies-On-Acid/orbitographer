use sha2::{Digest as _, Sha256};
use std::io;

pub const HEADER_BYTES: usize = 64;
pub const MAX_PIXELS: usize = 24 * 1024 * 1024;
pub type Digest = [u8; 32];
const MAGIC: &[u8; 8] = b"ORBMAT01";
const SCHEMA: u16 = 1;
const ENCODER: u16 = 1;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u8)]
pub enum Kind {
    Terrestrial = 1,
    Gas = 2,
    Stellar = 3,
}

impl Kind {
    // Photospheres contain packed linear heat and activity channels.
    const fn color(self) -> u8 {
        match self {
            Self::Stellar => 2,
            Self::Terrestrial | Self::Gas => 1,
        }
    }

    const fn planes(self) -> u8 {
        match self {
            Self::Terrestrial => 3,
            Self::Gas | Self::Stellar => 1,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Layout {
    pub kind: Kind,
    pub width: u32,
    pub height: u32,
}

impl Layout {
    pub fn bytes(self) -> io::Result<usize> {
        if self.width == 0 || self.height == 0 || self.width > 4096 || self.height > 4096 {
            return Err(invalid());
        }
        let bytes = self.width as usize * self.height as usize * usize::from(self.kind.planes()) * 4;
        if bytes > MAX_PIXELS {
            return Err(invalid());
        }
        Ok(bytes)
    }
}

#[derive(Clone, Copy, Debug)]
pub struct Envelope {
    pub layout: Layout,
    pub decoded: Digest,
}

impl Envelope {
    pub fn new(layout: Layout, pixels: &[u8]) -> io::Result<Self> {
        if layout.bytes()? != pixels.len() {
            return Err(invalid());
        }
        Ok(Self { layout, decoded: hash(pixels) })
    }

    pub fn encode(self) -> [u8; HEADER_BYTES] {
        let mut out = [0; HEADER_BYTES];
        out[..8].copy_from_slice(MAGIC);
        out[8..10].copy_from_slice(&SCHEMA.to_le_bytes());
        out[10..12].copy_from_slice(&ENCODER.to_le_bytes());
        out[12] = self.layout.kind as u8;
        // Codec 0 is raw. Remaining terrain planes are always linear.
        out[14] = self.layout.kind.planes();
        out[15] = self.layout.kind.color();
        out[16..20].copy_from_slice(&self.layout.width.to_le_bytes());
        out[20..24].copy_from_slice(&self.layout.height.to_le_bytes());
        let length = (self.layout.bytes().expect("validated layout") as u32).to_le_bytes();
        out[24..28].copy_from_slice(&length);
        out[28..32].copy_from_slice(&length);
        out[32..64].copy_from_slice(&self.decoded);
        out
    }

    pub fn decode(header: &[u8; HEADER_BYTES]) -> io::Result<Self> {
        let u32_at = |offset| u32::from_le_bytes(header[offset..offset + 4].try_into().expect("fixed header"));
        let kind = match header[12] {
            1 => Kind::Terrestrial,
            2 => Kind::Gas,
            3 => Kind::Stellar,
            _ => return Err(invalid()),
        };
        let layout = Layout { kind, width: u32_at(16), height: u32_at(20) };
        if &header[..8] != MAGIC
            || header[8..10] != SCHEMA.to_le_bytes()
            || header[10..12] != ENCODER.to_le_bytes()
            || header[13] != 0
            || header[14] != kind.planes()
            || header[15] != kind.color()
            || u32_at(24) != u32_at(28)
            || layout.bytes()? != u32_at(28) as usize
        {
            return Err(invalid());
        }
        Ok(Self { layout, decoded: header[32..64].try_into().expect("fixed digest") })
    }
}

fn invalid() -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, "Invalid material envelope")
}

pub fn hash(bytes: &[u8]) -> Digest {
    Sha256::digest(bytes).into()
}

pub fn hex(digest: &Digest) -> String {
    use std::fmt::Write;
    let mut out = String::with_capacity(64);
    for byte in digest {
        write!(&mut out, "{byte:02x}").expect("write to String");
    }
    out
}

pub fn parse_hex(src: &str) -> Option<Digest> {
    if src.len() != 64 || !src.bytes().all(|ch| ch.is_ascii_digit() || (b'a'..=b'f').contains(&ch)) {
        return None;
    }
    let mut digest = [0; 32];
    for (i, byte) in digest.iter_mut().enumerate() {
        *byte = u8::from_str_radix(&src[i * 2..i * 2 + 2], 16).ok()?;
    }
    Some(digest)
}
