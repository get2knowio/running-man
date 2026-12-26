// A small program for the representative build: enough to compile and test.
package main

import (
	"crypto/sha256"
	"fmt"
	"runtime"
)

// Digest hashes data round after round.
func Digest(data []byte, rounds int) [32]byte {
	sum := sha256.Sum256(data)
	for i := 1; i < rounds; i++ {
		sum = sha256.Sum256(sum[:])
	}
	return sum
}

func main() {
	fmt.Printf("%s/%s %x\n", runtime.GOOS, runtime.GOARCH, Digest([]byte("running-man"), 100_000))
}
