# WW2 Air Battle build helpers.
VERSION ?= $(shell git describe --tags --always --dirty 2>/dev/null || echo dev)
BIN     := bin/ww2-airbattle
GOFLAGS := -trimpath -buildvcs=false
LDFLAGS := -s -w -X github.com/rom/ww2-airbattle/internal/server.Version=$(VERSION)

# CGO must stay off: the sandbox uses syscall.AllThreadsSyscall, which only
# exists in cgo-free binaries. The result is a fully static executable.
export CGO_ENABLED=0

.PHONY: all build test test-go test-js vet run certs install uninstall docker clean

all: build

build:
	go build $(GOFLAGS) -ldflags '$(LDFLAGS)' -o $(BIN) ./cmd/ww2-airbattle

test: vet test-go test-js

vet:
	go vet ./...

test-go:
	go test ./...

test-js:
	node --test test/*.test.mjs

run: build
	$(BIN) -data-dir data -static-dir web -log-level debug

certs:
	scripts/gen-selfsigned.sh -d tls

install: build
	sudo scripts/install.sh -b $(BIN)

uninstall:
	sudo scripts/install.sh --uninstall

docker:
	docker build --build-arg VERSION=$(VERSION) -t ww2-airbattle:$(VERSION) .

clean:
	rm -rf bin
