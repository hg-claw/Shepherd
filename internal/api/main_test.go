package api

import (
	"os"
	"testing"

	"github.com/hg-claw/Shepherd/internal/auth"
)

func TestMain(m *testing.M) {
	auth.SetFastHashForTests()
	os.Exit(m.Run())
}
