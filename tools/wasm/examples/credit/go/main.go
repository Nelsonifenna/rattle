package main

import (
	"context"
	"fmt"
	"math"
	"os"
	"time"

	"github.com/tetratelabs/wazero"
)

func main() {
	if len(os.Args) != 2 {
		fmt.Fprintln(os.Stderr, "usage: go run . PROGRAM.wasm")
		os.Exit(2)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := run(ctx, os.Args[1]); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}

func run(ctx context.Context, path string) error {
	wasm, err := os.ReadFile(path)
	if err != nil {
		return err
	}
	runtime := wazero.NewRuntimeWithConfig(ctx, wazero.NewRuntimeConfig().WithCloseOnContextDone(true))
	defer runtime.Close(ctx)
	_, err = runtime.NewHostModuleBuilder("rattle").
		NewFunctionBuilder().WithFunc(func(kind uint32) { panic(fmt.Sprintf("abort %d", kind)) }).Export("abort").
		NewFunctionBuilder().WithFunc(func(uint32, uint32) { panic("trap") }).Export("trap").
		NewFunctionBuilder().WithFunc(math.Mod).Export("remainder").
		Instantiate(ctx)
	if err != nil {
		return err
	}
	_, err = runtime.NewHostModuleBuilder("ffi").
		NewFunctionBuilder().WithFunc(func(_ context.Context, account uint64) uint64 {
		if account == 7 {
			return 100
		}
		return 0
	}).Export("app::limit").Instantiate(ctx)
	if err != nil {
		return err
	}

	compiled, err := runtime.CompileModule(ctx, wasm)
	if err != nil {
		return err
	}
	defer compiled.Close(ctx)
	instance, err := runtime.InstantiateModule(ctx, compiled, wazero.NewModuleConfig().WithStartFunctions())
	if err != nil {
		return err
	}
	defer instance.Close(ctx)
	credit := instance.ExportedFunction("credit")
	if credit == nil {
		return fmt.Errorf("module does not export credit")
	}
	balances := map[uint64]uint64{}
	for _, op := range [][2]uint64{{7, 60}, {7, 50}, {7, 40}, {8, 1}} {
		account, amount := op[0], op[1]
		result, err := credit.Call(ctx, account, balances[account], amount)
		if err != nil {
			return err
		}
		if len(result) != 1 {
			return fmt.Errorf("expected a single balance")
		}
		balances[account] = result[0]
		fmt.Println(result[0])
	}
	return nil
}
