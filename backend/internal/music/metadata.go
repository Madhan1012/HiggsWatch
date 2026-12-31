package music

import (
	"bytes"
	"encoding/binary"
	"io"
	"math"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
	"unicode/utf16"
)

// AudioMetadata holds lightweight read-only metadata extracted from a local audio file.
type AudioMetadata struct {
	Title       string
	Artist      string
	Album       string
	DurationSec int
}

type cachedMeta struct {
	modTime time.Time
	size    int64
	meta    AudioMetadata
}

var (
	metaCacheMu sync.RWMutex
	metaCache   = map[string]cachedMeta{}
)

// ReadAudioMetadata extracts tags and duration from supported local audio files
// (currently MP3 with ID3v2/ID3v1 tags and Xing/VBRI/CBR duration). Results are
// cached in memory by path + (modTime, size). Never modifies files.
func ReadAudioMetadata(path string) AudioMetadata {
	info, err := os.Stat(path)
	if err != nil || info.IsDir() {
		return AudioMetadata{}
	}

	metaCacheMu.RLock()
	if c, ok := metaCache[path]; ok && c.size == info.Size() && c.modTime.Equal(info.ModTime()) {
		metaCacheMu.RUnlock()
		return c.meta
	}
	metaCacheMu.RUnlock()

	var meta AudioMetadata
	if strings.EqualFold(filepath.Ext(path), ".mp3") {
		meta = readMP3Metadata(path, info.Size())
	}

	metaCacheMu.Lock()
	if len(metaCache) > 20000 {
		metaCache = map[string]cachedMeta{}
	}
	metaCache[path] = cachedMeta{
		modTime: info.ModTime(),
		size:    info.Size(),
		meta:    meta,
	}
	metaCacheMu.Unlock()
	return meta
}

func readMP3Metadata(path string, fileSize int64) AudioMetadata {
	f, err := os.Open(path)
	if err != nil {
		return AudioMetadata{}
	}
	defer f.Close()

	var meta AudioMetadata
	var audioStart int64

	// 1. Parse ID3v2 header if present.
	var hdr [10]byte
	if _, err := io.ReadFull(f, hdr[:]); err == nil && string(hdr[0:3]) == "ID3" {
		major := hdr[3]
		flags := hdr[5]
		tagSize := int64(syncsafeUint32(hdr[6:10]))
		hasFooter := (flags & 0x10) != 0
		audioStart = 10 + tagSize
		if hasFooter {
			audioStart += 10
		}

		// Read up to 4 MiB of ID3v2 tag data for text frames (skipping huge embedded art safely).
		const maxID3Read = 4 * 1024 * 1024
		if tagSize > 0 && tagSize <= maxID3Read {
			tagBuf := make([]byte, tagSize)
			if _, err := io.ReadFull(f, tagBuf); err == nil {
				parseID3v2Frames(tagBuf, major, flags, &meta)
			}
		} else if tagSize > maxID3Read {
			// Still read the first 256 KiB in case text frames precede APIC.
			const headRead = 256 * 1024
			tagBuf := make([]byte, headRead)
			if n, _ := io.ReadFull(f, tagBuf); n > 0 {
				parseID3v2Frames(tagBuf[:n], major, flags, &meta)
			}
		}
	}

	// 2. Fallback to ID3v1 trailer if title/artist/album are missing.
	var id3v1Size int64
	if fileSize >= 128 {
		var v1 [128]byte
		if _, err := f.ReadAt(v1[:], fileSize-128); err == nil && string(v1[0:3]) == "TAG" {
			id3v1Size = 128
			if meta.Title == "" {
				meta.Title = trimNullSpace(string(v1[3:33]))
			}
			if meta.Artist == "" {
				meta.Artist = trimNullSpace(string(v1[33:63]))
			}
			if meta.Album == "" {
				meta.Album = trimNullSpace(string(v1[63:93]))
			}
		}
	}

	// 3. Parse first MPEG audio frame for duration (Xing/Info/VBRI or CBR fallback).
	if audioStart < fileSize {
		meta.DurationSec = parseMP3Duration(f, audioStart, fileSize, id3v1Size)
	}

	return meta
}

func syncsafeUint32(b []byte) uint32 {
	return uint32(b[0]&0x7f)<<21 |
		uint32(b[1]&0x7f)<<14 |
		uint32(b[2]&0x7f)<<7 |
		uint32(b[3]&0x7f)
}

func trimNullSpace(s string) string {
	s = strings.ReplaceAll(s, "\x00", "")
	return strings.TrimSpace(s)
}

func parseID3v2Frames(data []byte, major, flags byte, meta *AudioMetadata) {
	pos := 0
	// Skip extended header if flag bit 6 is set (ID3v2.3 / v2.4).
	if (flags&0x40) != 0 && len(data) >= 4 {
		var extSize int
		if major == 4 {
			extSize = int(syncsafeUint32(data[0:4]))
		} else {
			extSize = int(binary.BigEndian.Uint32(data[0:4])) + 4
		}
		if extSize > 0 && extSize <= len(data) {
			pos = extSize
		}
	}

	for pos < len(data) {
		if data[pos] == 0 {
			break // padding
		}
		if major == 2 {
			if pos+6 > len(data) {
				break
			}
			id := string(data[pos : pos+3])
			size := int(data[pos+3])<<16 | int(data[pos+4])<<8 | int(data[pos+5])
			pos += 6
			if size <= 0 || pos+size > len(data) {
				break
			}
			assignID3TextFrame(id, data[pos:pos+size], meta)
			pos += size
			continue
		}

		if pos+10 > len(data) {
			break
		}
		id := string(data[pos : pos+4])
		var size int
		if major == 4 {
			size = int(syncsafeUint32(data[pos+4 : pos+8]))
		} else {
			size = int(binary.BigEndian.Uint32(data[pos+4 : pos+8]))
		}
		pos += 10
		if size <= 0 || pos+size > len(data) {
			break
		}
		assignID3TextFrame(id, data[pos:pos+size], meta)
		pos += size
	}
}

func assignID3TextFrame(id string, payload []byte, meta *AudioMetadata) {
	switch id {
	case "TIT2", "TT2":
		if v := decodeID3Text(payload); v != "" && meta.Title == "" {
			meta.Title = v
		}
	case "TPE1", "TP1":
		if v := decodeID3Text(payload); v != "" && meta.Artist == "" {
			meta.Artist = v
		}
	case "TALB", "TAL":
		if v := decodeID3Text(payload); v != "" && meta.Album == "" {
			meta.Album = v
		}
	}
}

func decodeID3Text(payload []byte) string {
	if len(payload) < 2 {
		return ""
	}
	enc := payload[0]
	raw := payload[1:]
	switch enc {
	case 0: // ISO-8859-1
		raw = trimTrailingNulls(raw, 1)
		runes := make([]rune, len(raw))
		for i, b := range raw {
			runes[i] = rune(b)
		}
		return strings.TrimSpace(string(runes))
	case 1: // UTF-16 with BOM
		raw = trimTrailingNulls(raw, 2)
		if len(raw) < 2 {
			return ""
		}
		var order binary.ByteOrder = binary.BigEndian
		if raw[0] == 0xFF && raw[1] == 0xFE {
			order = binary.LittleEndian
			raw = raw[2:]
		} else if raw[0] == 0xFE && raw[1] == 0xFF {
			order = binary.BigEndian
			raw = raw[2:]
		}
		return strings.TrimSpace(decodeUTF16(raw, order))
	case 2: // UTF-16BE without BOM
		raw = trimTrailingNulls(raw, 2)
		return strings.TrimSpace(decodeUTF16(raw, binary.BigEndian))
	case 3: // UTF-8
		raw = trimTrailingNulls(raw, 1)
		return strings.TrimSpace(string(raw))
	default:
		return ""
	}
}

func trimTrailingNulls(b []byte, width int) []byte {
	if width == 2 {
		for len(b) >= 2 && b[len(b)-1] == 0 && b[len(b)-2] == 0 {
			b = b[:len(b)-2]
		}
		return b
	}
	return bytes.TrimRight(b, "\x00")
}

func decodeUTF16(raw []byte, order binary.ByteOrder) string {
	n := len(raw) / 2
	if n == 0 {
		return ""
	}
	u16 := make([]uint16, 0, n)
	for i := 0; i+1 < len(raw); i += 2 {
		v := order.Uint16(raw[i : i+2])
		if v == 0 {
			break
		}
		u16 = append(u16, v)
	}
	return string(utf16.Decode(u16))
}

var (
	mpeg1L3Bitrates = [16]int{0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 0}
	mpeg2L3Bitrates = [16]int{0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160, 0}
	mpeg1SampleRate = [4]int{44100, 48000, 32000, 0}
	mpeg2SampleRate = [4]int{22050, 24000, 16000, 0}
	mpeg25SampleRat = [4]int{11025, 12000, 8000, 0}
)

type mpegFrameHeader struct {
	version         int // 1 = MPEG1, 2 = MPEG2, 3 = MPEG2.5
	layer           int // 3 = Layer III
	bitrateKbps     int
	sampleRate      int
	samplesPerFrame int
	channelMode     int // 3 = mono
	frameSize       int
}

func parseMPEGFrameHeader(b []byte) (mpegFrameHeader, bool) {
	if len(b) < 4 {
		return mpegFrameHeader{}, false
	}
	if b[0] != 0xFF || (b[1]&0xE0) != 0xE0 {
		return mpegFrameHeader{}, false
	}
	verBits := (b[1] >> 3) & 0x03
	layerBits := (b[1] >> 1) & 0x03
	brIdx := (b[2] >> 4) & 0x0F
	srIdx := (b[2] >> 2) & 0x03
	pad := int((b[2] >> 1) & 0x01)
	chMode := int((b[3] >> 6) & 0x03)

	if verBits == 1 || layerBits != 1 { // only Layer III (layerBits == 1)
		return mpegFrameHeader{}, false
	}
	if brIdx == 0 || brIdx == 15 || srIdx == 3 {
		return mpegFrameHeader{}, false
	}

	var h mpegFrameHeader
	h.layer = 3
	h.channelMode = chMode
	switch verBits {
	case 3: // MPEG 1
		h.version = 1
		h.bitrateKbps = mpeg1L3Bitrates[brIdx]
		h.sampleRate = mpeg1SampleRate[srIdx]
		h.samplesPerFrame = 1152
	case 2: // MPEG 2
		h.version = 2
		h.bitrateKbps = mpeg2L3Bitrates[brIdx]
		h.sampleRate = mpeg2SampleRate[srIdx]
		h.samplesPerFrame = 576
	case 0: // MPEG 2.5
		h.version = 3
		h.bitrateKbps = mpeg2L3Bitrates[brIdx]
		h.sampleRate = mpeg25SampleRat[srIdx]
		h.samplesPerFrame = 576
	default:
		return mpegFrameHeader{}, false
	}
	if h.bitrateKbps <= 0 || h.sampleRate <= 0 {
		return mpegFrameHeader{}, false
	}
	if h.version == 1 {
		h.frameSize = (144000*h.bitrateKbps)/h.sampleRate + pad
	} else {
		h.frameSize = (72000*h.bitrateKbps)/h.sampleRate + pad
	}
	if h.frameSize < 24 {
		return mpegFrameHeader{}, false
	}
	return h, true
}

func parseMP3Duration(f *os.File, audioStart, fileSize, id3v1Size int64) int {
	const scanLen = 64 * 1024
	buf := make([]byte, scanLen)
	n, _ := f.ReadAt(buf, audioStart)
	buf = buf[:n]
	if len(buf) < 4 {
		return 0
	}

	for i := 0; i+4 <= len(buf); i++ {
		hdr, ok := parseMPEGFrameHeader(buf[i : i+4])
		if !ok {
			continue
		}
		// Verify a second frame follows at i+hdr.frameSize when within buffer (reduces false syncs).
		if i+hdr.frameSize+4 <= len(buf) {
			if _, ok2 := parseMPEGFrameHeader(buf[i+hdr.frameSize : i+hdr.frameSize+4]); !ok2 {
				continue
			}
		}

		// Check Xing / Info VBR header inside this first frame.
		var sideInfo int
		if hdr.version == 1 {
			if hdr.channelMode == 3 {
				sideInfo = 17
			} else {
				sideInfo = 32
			}
		} else {
			if hdr.channelMode == 3 {
				sideInfo = 9
			} else {
				sideInfo = 17
			}
		}
		xingOff := i + 4 + sideInfo
		if xingOff+12 <= len(buf) {
			tag := string(buf[xingOff : xingOff+4])
			if tag == "Xing" || tag == "Info" {
				flags := binary.BigEndian.Uint32(buf[xingOff+4 : xingOff+8])
				if (flags & 0x01) != 0 {
					frames := binary.BigEndian.Uint32(buf[xingOff+8 : xingOff+12])
					if frames > 0 {
						sec := float64(frames) * float64(hdr.samplesPerFrame) / float64(hdr.sampleRate)
						return int(math.Round(sec))
					}
				}
			}
		}

		// Check VBRI header (always at offset 4+32 = 36 from frame start).
		vbriOff := i + 36
		if vbriOff+18 <= len(buf) && string(buf[vbriOff:vbriOff+4]) == "VBRI" {
			frames := binary.BigEndian.Uint32(buf[vbriOff+14 : vbriOff+18])
			if frames > 0 {
				sec := float64(frames) * float64(hdr.samplesPerFrame) / float64(hdr.sampleRate)
				return int(math.Round(sec))
			}
		}

		// CBR fallback.
		audioBytes := fileSize - (audioStart + int64(i)) - id3v1Size
		if audioBytes <= 0 {
			return 0
		}
		sec := float64(audioBytes*8) / float64(hdr.bitrateKbps*1000)
		return int(math.Round(sec))
	}
	return 0
}
