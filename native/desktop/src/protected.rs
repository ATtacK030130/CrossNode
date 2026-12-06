//! Compile-time key sealing, closed-beta expiry check, and one-shot loopback
//! key handoff for protected Crossnode desktop builds (Windows & macOS).
#![allow(dead_code)]

use std::collections::hash_map::RandomState;
use std::hash::{BuildHasher, Hasher};
use std::io::{Read, Write};
use std::net::TcpListener;
use std::path::Path;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

mod sealed {
    include!(concat!(env!("OUT_DIR"), "/sealed_keys.rs"));
}

pub fn is_protected() -> bool {
    sealed::PROTECTED
}

pub fn check_beta_expiry() -> Result<(), String> {
    if sealed::BETA_EXPIRES_MS == 0 {
        return Ok(());
    }
    let now_ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    if now_ms > sealed::BETA_EXPIRES_MS {
        return Err(
            "此 Crossnode 内测版本已过使用期限，请联系发布方获取最新版本。".to_string(),
        );
    }
    Ok(())
}

pub struct BootHandoff {
    pub port: u16,
    pub nonce_hex: String,
    _thread: std::thread::JoinHandle<()>,
}

const SHA256_K: [u32; 64] = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];

fn sha256(parts: &[&[u8]]) -> [u8; 32] {
    let mut h: [u32; 8] = [
        0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab,
        0x5be0cd19,
    ];
    let mut buf = Vec::new();
    let mut total_len: u64 = 0;
    for part in parts {
        total_len += part.len() as u64;
        buf.extend_from_slice(part);
    }
    buf.push(0x80);
    while (buf.len() % 64) != 56 {
        buf.push(0);
    }
    buf.extend_from_slice(&(total_len * 8).to_be_bytes());
    for chunk in buf.chunks_exact(64) {
        let mut w = [0u32; 64];
        for i in 0..16 {
            w[i] = u32::from_be_bytes([
                chunk[i * 4],
                chunk[i * 4 + 1],
                chunk[i * 4 + 2],
                chunk[i * 4 + 3],
            ]);
        }
        for i in 16..64 {
            let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
            let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
            w[i] = w[i - 16]
                .wrapping_add(s0)
                .wrapping_add(w[i - 7])
                .wrapping_add(s1);
        }
        let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut hh] = h;
        for i in 0..64 {
            let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
            let ch = (e & f) ^ ((!e) & g);
            let t1 = hh
                .wrapping_add(s1)
                .wrapping_add(ch)
                .wrapping_add(SHA256_K[i])
                .wrapping_add(w[i]);
            let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
            let maj = (a & b) ^ (a & c) ^ (b & c);
            let t2 = s0.wrapping_add(maj);
            hh = g;
            g = f;
            f = e;
            e = d.wrapping_add(t1);
            d = c;
            c = b;
            b = a;
            a = t1.wrapping_add(t2);
        }
        h[0] = h[0].wrapping_add(a);
        h[1] = h[1].wrapping_add(b);
        h[2] = h[2].wrapping_add(c);
        h[3] = h[3].wrapping_add(d);
        h[4] = h[4].wrapping_add(e);
        h[5] = h[5].wrapping_add(f);
        h[6] = h[6].wrapping_add(g);
        h[7] = h[7].wrapping_add(hh);
    }
    let mut out = [0u8; 32];
    for (i, word) in h.iter().enumerate() {
        out[i * 4..(i + 1) * 4].copy_from_slice(&word.to_be_bytes());
    }
    out
}

fn sha256_ctr_xor(nonce: &[u8; 32], data: &[u8]) -> Vec<u8> {
    let mut out = vec![0u8; data.len()];
    let mut counter: u32 = 0;
    let mut offset = 0;
    while offset < data.len() {
        let ctr = counter.to_be_bytes();
        counter = counter.wrapping_add(1);
        let block = sha256(&[b"cn-boot-mask-v1:", nonce, &ctr]);
        let n = block.len().min(data.len() - offset);
        for i in 0..n {
            out[offset + i] = data[offset + i] ^ block[i];
        }
        offset += n;
    }
    out
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (&x, &y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

fn random_nonce() -> [u8; 32] {
    let u1 = uuid::Uuid::new_v4();
    let u2 = uuid::Uuid::new_v4();
    let mut extra = [0u8; 16];
    let mut h1 = RandomState::new().build_hasher();
    h1.write_u32(std::process::id());
    extra[..8].copy_from_slice(&h1.finish().to_le_bytes());
    let mut h2 = RandomState::new().build_hasher();
    if let Ok(d) = SystemTime::now().duration_since(UNIX_EPOCH) {
        h2.write_u128(d.as_nanos());
    }
    extra[8..].copy_from_slice(&h2.finish().to_le_bytes());
    sha256(&[b"cn-desktop-nonce-v1:", u1.as_bytes(), u2.as_bytes(), &extra])
}

fn to_hex(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(bytes.len() * 2);
    for &b in bytes {
        out.push(HEX[(b >> 4) as usize] as char);
        out.push(HEX[(b & 0x0f) as usize] as char);
    }
    out
}

fn zeroize_bytes(buf: &mut [u8]) {
    for b in buf.iter_mut() {
        unsafe { std::ptr::write_volatile(b, 0) };
    }
}

fn clean_path(path: &Path) -> String {
    let s = path.to_string_lossy();
    s.strip_prefix(r"\\?\").unwrap_or(&s).to_string()
}

pub fn start_host_handoff(runtime_root: &Path) -> Result<BootHandoff, String> {
    if !sealed::PROTECTED {
        return Err("Protected mode is not enabled in this binary.".into());
    }
    let pack_path = runtime_root.join("app.cnpack");
    if !pack_path.is_file() {
        return Err("受保护的应用资源包缺失（app.cnpack），请重新安装 Crossnode。".into());
    }

    let mut k_index = sealed::key_index().ok_or("Missing sealed index key.")?;
    let mut k_assets = sealed::key_assets().ok_or("Missing sealed assets key.")?;
    let mut k_host = sealed::key_host().ok_or("Missing sealed host key.")?;
    let mut k_workers = sealed::key_workers().ok_or("Missing sealed workers key.")?;
    let mut k_runners = sealed::key_runners().ok_or("Missing sealed runners key.")?;

    let payload = serde_json::json!({
        "v": 1,
        "pack": clean_path(&pack_path),
        "root": clean_path(runtime_root),
        "entry": "native/workbench-host.jsc",
        "keys": {
            "index": to_hex(&k_index),
            "assets": to_hex(&k_assets),
            "host": to_hex(&k_host),
            "workers": to_hex(&k_workers),
            "runners": to_hex(&k_runners),
        }
    });
    zeroize_bytes(&mut k_index);
    zeroize_bytes(&mut k_assets);
    zeroize_bytes(&mut k_host);
    zeroize_bytes(&mut k_workers);
    zeroize_bytes(&mut k_runners);

    let nonce = random_nonce();
    let nonce_hex = to_hex(&nonce);
    let mut plain = payload.to_string().into_bytes();
    let mut masked = sha256_ctr_xor(&nonce, &plain);
    zeroize_bytes(&mut plain);

    let listener = TcpListener::bind("127.0.0.1:0")
        .map_err(|e| format!("Failed to bind protected boot channel: {e}"))?;
    let port = listener
        .local_addr()
        .map_err(|e| format!("Failed to inspect protected boot port: {e}"))?
        .port();
    listener
        .set_nonblocking(true)
        .map_err(|e| format!("Failed to configure protected boot channel: {e}"))?;

    let thread = std::thread::spawn(move || {
        let deadline = Instant::now() + Duration::from_secs(15);
        while Instant::now() < deadline {
            match listener.accept() {
                Ok((mut stream, _)) => {
                    let _ = stream.set_nonblocking(false);
                    let _ = stream.set_read_timeout(Some(Duration::from_secs(3)));
                    let _ = stream.set_write_timeout(Some(Duration::from_secs(3)));
                    let mut received = [0u8; 32];
                    if stream.read_exact(&mut received).is_ok() && constant_time_eq(&received, &nonce)
                    {
                        let len = (masked.len() as u32).to_be_bytes();
                        let _ = stream.write_all(&len);
                        let _ = stream.write_all(&masked);
                        let _ = stream.flush();
                    }
                    break;
                }
                Err(err) if err.kind() == std::io::ErrorKind::WouldBlock => {
                    std::thread::sleep(Duration::from_millis(2));
                }
                Err(_) => break,
            }
        }
        zeroize_bytes(&mut masked);
    });

    Ok(BootHandoff {
        port,
        nonce_hex,
        _thread: thread,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn desktop_sha256_and_mask_roundtrip() {
        assert_eq!(
            to_hex(&sha256(&[b"abc"])),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
        let nonce = [0x5au8; 32];
        let sample = b"crossnode-desktop-handoff";
        let masked = sha256_ctr_xor(&nonce, sample);
        assert_eq!(sha256_ctr_xor(&nonce, &masked).as_slice(), sample.as_slice());
    }
}
