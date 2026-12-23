package auth

import (
	"os"
	"testing"
)

func TestMain(m *testing.M) {
	SetFastHashForTests()
	os.Exit(m.Run())
}
