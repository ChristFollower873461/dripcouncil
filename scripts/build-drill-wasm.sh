#!/usr/bin/env sh
set -eu

script_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
project_root=$(CDPATH= cd -- "$script_dir/.." && pwd)
manifest="$project_root/rust/drill-engine/Cargo.toml"
target="wasm32-unknown-unknown"
artifact="$project_root/rust/drill-engine/target/$target/release/drill_engine.wasm"
destination="$project_root/wasm/drill_engine.wasm"

if ! command -v rustup >/dev/null 2>&1 || ! rustup target list --installed | grep -qx "$target"; then
  echo "Missing Rust target: $target" >&2
  echo "Install it with: rustup target add $target" >&2
  exit 1
fi

unset RUSTFLAGS
export CARGO_ENCODED_RUSTFLAGS="--remap-path-prefix=$project_root=/workspace"
python3 "$project_root/python/drill_deck.py" --check
cargo build --locked --release --target "$target" --manifest-path "$manifest"
mkdir -p "$project_root/wasm"
cp "$artifact" "$destination"
node "$script_dir/strip-wasm-custom-sections.mjs" "$destination"
chmod 644 "$destination"

byte_count=$(wc -c < "$destination" | tr -d ' ')
echo "Built wasm/drill_engine.wasm ($byte_count bytes)"
