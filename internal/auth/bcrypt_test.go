package auth

import (
	"testing"

	"golang.org/x/crypto/bcrypt"
)

func TestDummyHashIsValidAndRejects(t *testing.T) {
	cost, err := bcrypt.Cost([]byte(DummyHash))
	if err != nil {
		t.Fatalf("DummyHash is not a valid bcrypt hash: %v", err)
	}
	if cost != DefaultBcryptCost {
		t.Fatalf("DummyHash cost = %d, want %d", cost, DefaultBcryptCost)
	}
	if VerifyPassword(DummyHash, "anything") {
		t.Fatal("DummyHash must not verify any input password")
	}
}
