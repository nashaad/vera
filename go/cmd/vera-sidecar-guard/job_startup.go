package main

type jobStarter interface {
	prepare() error
	startSuspended() error
	assign() error
	resume() error
	abort()
}

func startJob(steps jobStarter) error {
	for _, step := range []func() error{steps.prepare, steps.startSuspended, steps.assign, steps.resume} {
		if err := step(); err != nil {
			steps.abort()
			return err
		}
	}
	return nil
}
