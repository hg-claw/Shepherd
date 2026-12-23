package auth

import "golang.org/x/crypto/bcrypt"

// DefaultBcryptCost is the production bcrypt cost factor.
const DefaultBcryptCost = 12

// DummyHash is a valid bcrypt hash (cost 12) of an arbitrary fixed string. It is
// used only to spend constant bcrypt time on the login username-not-found path so
// response latency cannot distinguish a missing user from a wrong password.
const DummyHash = "$2a$12$AHF.apOKYbCydULJSlOhA.kpg4BSLCHiTJEF9Vjhs0WR3e1Aled5q"

var (
	bcryptCost = DefaultBcryptCost
	dummyHash  = DummyHash
)

// SetFastHashForTests lowers bcrypt work factor for the current test binary so
// `go test -race` does not spend minutes inside Blowfish key expansion.
// Must only be called from TestMain before tests execute.
func SetFastHashForTests() {
	bcryptCost = bcrypt.MinCost
	if h, err := bcrypt.GenerateFromPassword([]byte("dummy-test-only"), bcrypt.MinCost); err == nil {
		dummyHash = string(h)
	}
}

// CurrentDummyHash returns the active dummy hash used on login misses
// (always DummyHash at DefaultBcryptCost in production).
func CurrentDummyHash() string {
	return dummyHash
}

func HashPassword(plain string) (string, error) {
	b, err := bcrypt.GenerateFromPassword([]byte(plain), bcryptCost)
	if err != nil {
		return "", err
	}
	return string(b), nil
}

func VerifyPassword(hash, plain string) bool {
	return bcrypt.CompareHashAndPassword([]byte(hash), []byte(plain)) == nil
}
