package main

import (
	"fmt"
	"os"

	"github.com/4fuu/cfsm-next/agent/internal/cli"
)

var version = "1.3.0"

func main() {
	if err := cli.Execute(os.Args[1:], version); err != nil {
		fmt.Fprintf(os.Stderr, "[ERROR] %v\n", err)
		os.Exit(1)
	}
}
