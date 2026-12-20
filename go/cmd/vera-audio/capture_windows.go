//go:build windows

package main

import (
	"fmt"
	"io"
	"runtime"
	"syscall"
	"time"
	"unsafe"
)

const (
	waveMapper   = 0xFFFFFFFF
	whdrDone     = 0x00000001
	bufferCount  = 8
	bufferBytes  = 3200 // 100 ms of 16 kHz mono PCM16
	pollInterval = 10 * time.Millisecond
	drainTimeout = 200 * time.Millisecond
)

var (
	winmm                     = syscall.NewLazyDLL("winmm.dll")
	procWaveInOpen            = winmm.NewProc("waveInOpen")
	procWaveInPrepareHeader   = winmm.NewProc("waveInPrepareHeader")
	procWaveInUnprepareHeader = winmm.NewProc("waveInUnprepareHeader")
	procWaveInAddBuffer       = winmm.NewProc("waveInAddBuffer")
	procWaveInStart           = winmm.NewProc("waveInStart")
	procWaveInStop            = winmm.NewProc("waveInStop")
	procWaveInReset           = winmm.NewProc("waveInReset")
	procWaveInClose           = winmm.NewProc("waveInClose")
)

type waveFormatEx struct {
	formatTag      uint16
	channels       uint16
	samplesPerSec  uint32
	avgBytesPerSec uint32
	blockAlign     uint16
	bitsPerSample  uint16
	cbSize         uint16
}

type waveHdr struct {
	data          uintptr
	bufferLength  uint32
	bytesRecorded uint32
	user          uintptr
	flags         uint32
	loops         uint32
	next          uintptr
	reserved      uintptr
}

func capture(stop <-chan struct{}, out io.Writer) error {
	var handle uintptr
	format := waveFormatEx{
		formatTag:      1,
		channels:       1,
		samplesPerSec:  sampleRate,
		avgBytesPerSec: sampleRate * 2,
		blockAlign:     2,
		bitsPerSample:  16,
	}
	if res, _, _ := procWaveInOpen.Call(
		uintptr(unsafe.Pointer(&handle)),
		uintptr(waveMapper),
		uintptr(unsafe.Pointer(&format)),
		0, 0, 0,
	); res != 0 {
		return fmt.Errorf("could not open the microphone (waveInOpen error %d)", res)
	}
	defer procWaveInClose.Call(handle)

	buffers := make([][]byte, bufferCount)
	headers := make([]waveHdr, bufferCount)
	prepared := 0
	defer func() {
		for i := 0; i < prepared; i++ {
			procWaveInUnprepareHeader.Call(handle, uintptr(unsafe.Pointer(&headers[i])), unsafe.Sizeof(headers[i]))
		}
		runtime.KeepAlive(buffers)
		runtime.KeepAlive(headers)
	}()
	for i := range buffers {
		buffers[i] = make([]byte, bufferBytes)
		headers[i] = waveHdr{
			data:         uintptr(unsafe.Pointer(&buffers[i][0])),
			bufferLength: bufferBytes,
		}
		if res, _, _ := procWaveInPrepareHeader.Call(handle, uintptr(unsafe.Pointer(&headers[i])), unsafe.Sizeof(headers[i])); res != 0 {
			return fmt.Errorf("could not prepare a recording buffer (error %d)", res)
		}
		prepared++
		if res, _, _ := procWaveInAddBuffer.Call(handle, uintptr(unsafe.Pointer(&headers[i])), unsafe.Sizeof(headers[i])); res != 0 {
			return fmt.Errorf("could not queue a recording buffer (error %d)", res)
		}
	}
	if res, _, _ := procWaveInStart.Call(handle); res != 0 {
		return fmt.Errorf("could not start recording (error %d)", res)
	}

	writeDone := func() (bool, error) {
		wrote := false
		for i := range headers {
			if headers[i].flags&whdrDone == 0 {
				continue
			}
			if headers[i].bytesRecorded > 0 {
				if _, err := out.Write(buffers[i][:headers[i].bytesRecorded]); err != nil {
					return wrote, err
				}
				wrote = true
			}
			headers[i].bytesRecorded = 0
			headers[i].flags &^= whdrDone
		}
		return wrote, nil
	}
	requeue := func() {
		for i := range headers {
			procWaveInAddBuffer.Call(handle, uintptr(unsafe.Pointer(&headers[i])), unsafe.Sizeof(headers[i]))
		}
	}

	for {
		select {
		case <-stop:
			procWaveInStop.Call(handle)
			deadline := time.Now().Add(drainTimeout)
			for {
				if _, err := writeDone(); err != nil {
					return err
				}
				if time.Now().After(deadline) {
					procWaveInReset.Call(handle)
					return nil
				}
				time.Sleep(pollInterval)
			}
		default:
			if _, err := writeDone(); err != nil {
				procWaveInStop.Call(handle)
				procWaveInReset.Call(handle)
				return err
			}
			requeue()
			time.Sleep(pollInterval)
		}
	}
}
