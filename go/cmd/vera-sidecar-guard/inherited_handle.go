package main

import "encoding/binary"

func inheritedPIDHandle(data []byte, width int) (uintptr, bool) {
	if len(data) < 4 || (width != 4 && width != 8) {
		return 0, false
	}
	count := int(binary.LittleEndian.Uint32(data[:4]))
	if count < 4 || count > 256 || len(data) < 4+count || data[4+3]&1 == 0 {
		return 0, false
	}
	offset := 4 + count + 3*width
	if len(data) < offset+width {
		return 0, false
	}
	var value uint64
	if width == 4 {
		value = uint64(binary.LittleEndian.Uint32(data[offset:]))
		if value == 0xffffffff {
			return 0, false
		}
	} else {
		value = binary.LittleEndian.Uint64(data[offset:])
		if value == ^uint64(0) {
			return 0, false
		}
	}
	if value == 0 {
		return 0, false
	}
	return uintptr(value), true
}
