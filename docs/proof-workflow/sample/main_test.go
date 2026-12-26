package main

import (
	"crypto/sha256"
	"testing"
)

func TestDigestChainsItsRounds(t *testing.T) {
	once := sha256.Sum256([]byte("a"))
	if Digest([]byte("a"), 1) != once {
		t.Fatal("one round is a plain hash")
	}
	if Digest([]byte("a"), 2) != sha256.Sum256(once[:]) {
		t.Fatal("two rounds hash the hash")
	}
}
