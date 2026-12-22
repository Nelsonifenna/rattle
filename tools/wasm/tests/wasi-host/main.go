// Run the same Preview 1 guest as the Node test with explicit host grants.
package main

import (
	"context"
	"errors"
	"os"

	"github.com/tetratelabs/wazero"
	"github.com/tetratelabs/wazero/imports/wasi_snapshot_preview1"
	"github.com/tetratelabs/wazero/sys"
)

type shortWriter struct{ *os.File }

func (w shortWriter) Write(p []byte) (int, error) {
	return w.File.Write(p[:min(2, len(p))])
}

func run() int {
	ctx := context.Background()
	r := wazero.NewRuntime(ctx)
	defer r.Close(ctx)
	wasi_snapshot_preview1.MustInstantiate(ctx, r)
	b, err := os.ReadFile(os.Args[1])
	if err != nil {
		panic(err)
	}
	cfg := wazero.NewModuleConfig().WithArgs("program", "demo").WithStdout(os.Stdout).WithStderr(os.Stderr)
	switch os.Args[2] {
	case "allow":
		cfg = cfg.WithEnv("DEMO", "yes").WithFSConfig(wazero.NewFSConfig().WithReadOnlyDirMount(os.Args[3], "/input"))
	case "short":
		cfg = cfg.WithStdout(shortWriter{os.Stdout}).WithStderr(shortWriter{os.Stderr})
	case "deny":
	default:
		panic("unknown grant")
	}
	_, err = r.InstantiateWithConfig(ctx, b, cfg)
	var exit *sys.ExitError
	if errors.As(err, &exit) {
		return int(exit.ExitCode())
	}
	if err != nil {
		panic(err)
	}
	return 0
}

func main() { os.Exit(run()) }
