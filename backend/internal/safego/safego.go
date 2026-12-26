// Package safego starts background goroutines that cannot crash the process: a panic is
// recovered and logged with the job name and stack. Echo's Recover middleware only covers
// request goroutines.
package safego

import (
	"log"
	"runtime/debug"
)

// Go runs fn in a new goroutine. A panic in fn is recovered and logged on logger (nil =
// the standard logger). Deferred calls inside fn (wg.Done, map clean-up) still run.
func Go(logger *log.Logger, name string, fn func()) {
	go Run(logger, name, fn)
}

// Run calls fn in the current goroutine and recovers a panic like Go. It reports whether fn
// returned normally.
func Run(logger *log.Logger, name string, fn func()) (ok bool) {
	defer func() {
		if r := recover(); r != nil {
			if logger == nil {
				logger = log.Default()
			}
			logger.Printf("background %s panicked: %v\n%s", name, r, debug.Stack())
			ok = false
		}
	}()
	fn()
	return true
}
