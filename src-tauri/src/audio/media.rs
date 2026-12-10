use crate::domain::{AppError, Result};
use hound::{SampleFormat, WavSpec, WavWriter};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fs::File,
    io::{Cursor, Read, Seek, SeekFrom, Write},
    path::Path,
};
use symphonia::core::{
    codecs::audio::{
        AudioCodecParameters,
        well_known::{CODEC_ID_AAC, CODEC_ID_MP3, CODEC_ID_PCM_S16LE},
    },
    formats::{
        Track,
        probe::Hint,
        well_known::{FORMAT_ID_ISOMP4, FORMAT_ID_MP3, FORMAT_ID_WAVE},
    },
    io::MediaSourceStream,
};

pub(super) const MAX_BYTES: u64 = 50 * 1024 * 1024;
pub(super) const MAX_SECONDS: u64 = 2 * 60 * 60;
pub(super) const PART_SECONDS: usize = 30;
pub(super) const UNKNOWN_COVERAGE: &str =
    "区间按本地解码采样计算；服务只提供文字，无法核验逐字时间、识别完整性或说话人。";

#[derive(Default)]
struct StereoMix {
    compensate: Option<bool>,
    gain: f64,
}

impl StereoMix {
    fn sample(&mut self, l: i16, r: i16) -> i16 {
        let (l, r) = (i32::from(l), i32::from(r));
        let sum = l + r;
        if l.signum() * r.signum() != -1 {
            return (sum / 2) as i16;
        }
        let peak = l.abs().max(r.abs());
        // 用不同门限进入和退出反相补偿，固定声道增益不会停在相消的中间权重。
        let enabled = match self.compensate {
            Some(false) => sum.abs() * 5 < peak,
            _ => sum.abs() * 3 < peak,
        };
        let target = if enabled { 1.0 } else { 0.0 };
        self.gain = if self.compensate.is_none() {
            target
        } else {
            self.gain + (target - self.gain).clamp(-1.0 / 128.0, 1.0 / 128.0)
        };
        self.compensate = Some(enabled);
        // 只补两路抵消的幅度，任一侧趋于静音时自然回到平均值。
        let overlap = l.signum() * l.abs().min(r.abs());
        (f64::from(sum) / 2.0 + self.gain * f64::from(overlap)) as i16
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Media {
    pub extension: String,
    pub sample_rate: u32,
    pub channels: usize,
    pub frames: u64,
    pub incomplete: Option<String>,
}

pub(super) fn copy_and_hash(mut input: File, mut output: impl Write) -> Result<(u64, String)> {
    let mut sha = Sha256::new();
    let mut bytes = 0_u64;
    let mut block = [0_u8; 65536];
    loop {
        let n = input.read(&mut block)?;
        if n == 0 {
            break;
        }
        bytes += n as u64;
        if bytes > MAX_BYTES {
            return Err(AppError::invalid("音频超过 50 MiB，请先分割。"));
        }
        sha.update(&block[..n]);
        output.write_all(&block[..n])?;
    }
    if bytes == 0 {
        return Err(AppError::invalid("音频文件为空。"));
    }
    Ok((bytes, format!("{:x}", sha.finalize())))
}

pub(super) fn wav_spec(rate: u32) -> WavSpec {
    WavSpec {
        channels: 1,
        sample_rate: rate,
        bits_per_sample: 16,
        sample_format: SampleFormat::Int,
    }
}

pub(super) fn wav(samples: &[i16], rate: u32) -> Result<Vec<u8>> {
    let mut data = Cursor::new(Vec::with_capacity(44 + 2 * samples.len()));
    let mut writer = WavWriter::new(&mut data, wav_spec(rate)).map_err(wav_error)?;
    for &s in samples {
        writer.write_sample(s).map_err(wav_error)?;
    }
    writer.finalize().map_err(wav_error)?;
    Ok(data.into_inner())
}

pub(super) fn wav_error(_: hound::Error) -> AppError {
    AppError::new("AUDIO_IO", "录音片段未能写入，请检查磁盘。")
}

// 只接受普通 AAC-LC AudioSpecificConfig；带 SBR/PS 的显式或向后兼容扩展均排除。
fn aac_lc(bytes: &[u8]) -> bool {
    let bits = |i: usize, n: usize| -> Option<u32> {
        if i + n > bytes.len() * 8 {
            return None;
        }
        Some((i..i + n).fold(0, |v, j| {
            v << 1 | u32::from(bytes[j / 8] >> (7 - j % 8) & 1)
        }))
    };
    if bits(0, 5) != Some(2)
        || bits(5, 4).is_none_or(|v| v >= 13)
        || !matches!(bits(9, 4), Some(1 | 2))
        || bits(13, 3) != Some(0)
    {
        return false;
    }
    bytes.len() == 2
        || (bits(16, 11) == Some(0x2b7) && bits(27, 5) == Some(5) && bits(32, 1) == Some(0))
}

pub(super) fn decode(
    path: &Path,
    ext: &str,
    part: impl FnMut(u64, u32, &[i16]) -> Result<()>,
) -> Result<Media> {
    decode_file(File::open(path)?, ext, part)
}
pub(super) fn one_audio_track<'a>(
    tracks: &'a [Track],
    ext: &str,
) -> Result<(&'a Track, &'a AudioCodecParameters)> {
    if ext == "m4a" && tracks.iter().any(|t| t.codec_params.is_none()) {
        return Err(AppError::invalid(
            "M4A 含有无法识别的轨道，请单独导出未加密的 AAC-LC 音轨。",
        ));
    }
    let mut audio = tracks
        .iter()
        .filter_map(|t| Some((t, t.codec_params.as_ref()?.audio()?)));
    let single = audio
        .next()
        .ok_or_else(|| AppError::invalid("文件没有可识别的音轨。"))?;
    if audio.next().is_some() {
        return Err(AppError::invalid(
            "文件有多条音轨，请先导出一条要转写的音轨。",
        ));
    }
    Ok(single)
}
pub(super) fn decode_file(
    mut file: File,
    ext: &str,
    mut part: impl FnMut(u64, u32, &[i16]) -> Result<()>,
) -> Result<Media> {
    let bytes = file.metadata()?.len();
    if bytes == 0 || bytes > MAX_BYTES {
        return Err(AppError::invalid("音频须非空且不超过 50 MiB。"));
    }
    let mut incomplete = None;
    if ext == "wav" {
        let mut header = [0; 12];
        file.read_exact(&mut header)
            .map_err(|_| AppError::invalid("WAV 文件头不完整。"))?;
        if &header[..4] != b"RIFF" || &header[8..] != b"WAVE" {
            return Err(AppError::invalid("RIFF/WAVE 容器标识无效。"));
        }
        if u64::from(u32::from_le_bytes(header[4..8].try_into().unwrap())) + 8 != bytes {
            incomplete =
                Some("RIFF 声明的长度与文件不符，仅保留可解码的前缀，之后范围未知。".into());
        }
        file.seek(SeekFrom::Start(0))?;
    }
    let stream = MediaSourceStream::new(Box::new(file), Default::default());
    let mut format = symphonia::default::get_probe()
        .probe(&Hint::new(), stream, Default::default(), Default::default())
        .map_err(|_| AppError::invalid("无法识别音频容器，文件可能损坏。"))?;
    let format_id = format.format_info().format;
    let (track, params) = one_audio_track(format.tracks(), ext)?;
    let supported = match ext {
        "mp3" => format_id == FORMAT_ID_MP3 && params.codec == CODEC_ID_MP3,
        "wav" => format_id == FORMAT_ID_WAVE && params.codec == CODEC_ID_PCM_S16LE,
        "m4a" => {
            format_id == FORMAT_ID_ISOMP4
                && params.codec == CODEC_ID_AAC
                && params.extra_data.as_deref().is_some_and(aac_lc)
        }
        _ => false,
    };
    if !supported {
        return Err(AppError::invalid(
            "扩展名、容器或实际编码不符。支持 MP3 Layer III、PCM16 WAV 和未加密的 AAC-LC M4A。",
        ));
    }
    let track_id = track.id;
    let expected = track.num_frames;
    let mut decoder = symphonia::default::get_codecs()
        .make_audio_decoder(params, &Default::default())
        .map_err(|_| AppError::invalid("音轨参数不受支持。"))?;
    let mut media = Media {
        extension: ext.into(),
        sample_rate: 0,
        channels: 0,
        frames: 0,
        incomplete,
    };
    let mut interleaved = Vec::<i16>::new();
    let mut buffer = Vec::<i16>::new();
    let mut stereo = StereoMix::default();
    let mut emitted = 0;
    loop {
        let packet = match format.next_packet() {
            Ok(Some(p)) => p,
            Ok(None) => break,
            Err(_) => {
                media.incomplete = Some("容器读取中断，之后的音频范围未知。".into());
                break;
            }
        };
        if packet.track_id != track_id {
            continue;
        }
        let decoded = match decoder.decode(&packet) {
            Ok(data) => data,
            Err(_) => {
                media.incomplete = Some("音轨出现不可解码的帧，之后的范围未知。".into());
                break;
            }
        };
        let rate = decoded.spec().rate();
        let channels = decoded.spec().channels().count();
        if !(1..=2).contains(&channels) || !matches!(rate, 16000 | 44100 | 48000) {
            return Err(AppError::invalid(
                "支持单／双声道及 16、44.1、48 kHz 采样率。",
            ));
        }
        if media.sample_rate != 0 && (media.sample_rate != rate || media.channels != channels) {
            media.incomplete = Some("音轨中途改变采样格式，之后范围未知。".into());
            break;
        }
        media.sample_rate = rate;
        media.channels = channels;
        interleaved.resize(decoded.samples_interleaved(), 0);
        decoded.copy_to_slice_interleaved(&mut interleaved);
        for frame in interleaved.chunks_exact(channels) {
            let sample = if let [left, right] = frame {
                stereo.sample(*left, *right)
            } else {
                frame[0]
            };
            buffer.push(sample);
            media.frames += 1;
            if media.frames > MAX_SECONDS * u64::from(rate) {
                return Err(AppError::invalid("音频超过 2 小时，请分割后重新导入。"));
            }
            if buffer.len() == rate as usize * PART_SECONDS {
                part(emitted, rate, &buffer)?;
                emitted += buffer.len() as u64;
                buffer.clear();
            }
        }
    }
    if !buffer.is_empty() {
        part(emitted, media.sample_rate, &buffer)?;
    }
    if media.frames == 0 {
        return Err(AppError::invalid("没有成功解码的采样，无法导入。"));
    }
    if expected.is_some_and(|n| n != media.frames) && media.incomplete.is_none() {
        media.incomplete = Some("容器标注的采样数与解码结果不一致，覆盖范围无法确认。".into());
    }
    Ok(media)
}
