package music

import (
	"bytes"
	"encoding/binary"
	"os"
	"path/filepath"
	"testing"
)

// buildTestMP3 creates a synthetic valid ID3v2.3 + MPEG1 Layer III (128kbps, 44100Hz)
// file with a Xing header encoding exact frame count for targetDurationSec.
func buildTestMP3(title, artist, album string, targetDurationSec int) []byte {
	var id3 bytes.Buffer
	writeFrame := func(id, val string) {
		if val == "" {
			return
		}
		payload := append([]byte{3}, []byte(val)...) // encoding 3 = UTF-8
		id3.WriteString(id)
		var sz [4]byte
		binary.BigEndian.PutUint32(sz[:], uint32(len(payload)))
		id3.Write(sz[:])
		id3.Write([]byte{0, 0}) // flags
		id3.Write(payload)
	}
	writeFrame("TIT2", title)
	writeFrame("TPE1", artist)
	writeFrame("TALB", album)

	tagBytes := id3.Bytes()
	var out bytes.Buffer
	out.WriteString("ID3")
	out.Write([]byte{3, 0, 0}) // v2.3.0, flags=0
	sz := uint32(len(tagBytes))
	out.Write([]byte{
		byte((sz >> 21) & 0x7F),
		byte((sz >> 14) & 0x7F),
		byte((sz >> 7) & 0x7F),
		byte(sz & 0x7F),
	})
	out.Write(tagBytes)

	// MPEG1 Layer III, 128 kbps (brIdx=9), 44100 Hz (srIdx=0), stereo (chMode=0), pad=0 -> frameSize = 417 bytes.
	frameSize := 417
	frame1 := make([]byte, frameSize)
	frame1[0] = 0xFF
	frame1[1] = 0xFB // MPEG1 (11), Layer III (01), no CRC (1)
	frame1[2] = 0x90 // 128kbps (1001), 44100Hz (00), pad=0
	frame1[3] = 0x00 // stereo

	// Xing header at offset 4 + 32 = 36
	copy(frame1[36:40], "Xing")
	binary.BigEndian.PutUint32(frame1[40:44], 0x01) // frames field present
	frames := uint32((float64(targetDurationSec) * 44100.0 / 1152.0) + 0.5)
	binary.BigEndian.PutUint32(frame1[44:48], frames)

	// Second valid frame so sync verification passes.
	frame2 := make([]byte, frameSize)
	copy(frame2[0:4], frame1[0:4])

	out.Write(frame1)
	out.Write(frame2)
	return out.Bytes()
}

func TestReadAudioMetadataMP3(t *testing.T) {
	dir := t.TempDir()
	p := filepath.Join(dir, "01 - filename_fallback.mp3")
	data := buildTestMP3("Aishite Aishite Aishite", "Ado", "Zanmu", 258)
	if err := os.WriteFile(p, data, 0o600); err != nil {
		t.Fatal(err)
	}

	meta := ReadAudioMetadata(p)
	if meta.Title != "Aishite Aishite Aishite" {
		t.Fatalf("Title = %q, want %q", meta.Title, "Aishite Aishite Aishite")
	}
	if meta.Artist != "Ado" {
		t.Fatalf("Artist = %q, want %q", meta.Artist, "Ado")
	}
	if meta.Album != "Zanmu" {
		t.Fatalf("Album = %q, want %q", meta.Album, "Zanmu")
	}
	if meta.DurationSec < 257 || meta.DurationSec > 259 {
		t.Fatalf("DurationSec = %d, want ~258", meta.DurationSec)
	}
}

func TestReadAudioMetadataFallbackOnInvalidBytes(t *testing.T) {
	dir := t.TempDir()
	p := filepath.Join(dir, "invalid.mp3")
	if err := os.WriteFile(p, []byte("not an mp3"), 0o600); err != nil {
		t.Fatal(err)
	}
	meta := ReadAudioMetadata(p)
	if meta.Title != "" || meta.Artist != "" || meta.DurationSec != 0 {
		t.Fatalf("expected empty metadata on invalid mp3, got %+v", meta)
	}
}
