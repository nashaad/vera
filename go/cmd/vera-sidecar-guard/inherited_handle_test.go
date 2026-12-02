package main

import (
	"encoding/binary"
	"testing"
)

func TestInheritedPIDHandle(t *testing.T) {
	for _, width := range []int{4, 8} {
		data := make([]byte, 4+4+4*width)
		binary.LittleEndian.PutUint32(data, 4)
		data[7] = 1
		offset := 8 + 3*width
		if width == 4 {
			binary.LittleEndian.PutUint32(data[offset:], 456)
		} else {
			binary.LittleEndian.PutUint64(data[offset:], 456)
		}
		if got, ok := inheritedPIDHandle(data, width); !ok || got != 456 {
			t.Fatalf("width %d: got %d, %v", width, got, ok)
		}
		data[7] = 0
		if _, ok := inheritedPIDHandle(data, width); ok {
			t.Fatalf("width %d: accepted a closed descriptor", width)
		}
		data[7] = 1
		if _, ok := inheritedPIDHandle(data[:len(data)-1], width); ok {
			t.Fatalf("width %d: accepted truncated data", width)
		}
	}
	if _, ok := inheritedPIDHandle([]byte{255, 255, 255, 255}, 8); ok {
		t.Fatal("accepted an invalid descriptor count")
	}
}
