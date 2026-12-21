# Third-Party Notices

Dispatch itself is licensed under the MIT License (see `LICENSE`).
When built or distributed as a container image with all dependencies bundled, the following third-party components and licenses apply:

## unkernel (`unkernel`)
- **Upstream Repository:** https://github.com/pithings/unkernel
- **License:** `MIT AND GPL-2.0-only`
- **Notice:** The `unkernel` JavaScript/TypeScript runtime wrapper is licensed under the MIT License, while the bundled WebAssembly-compiled Linux kernel binary (`vmlinux.wasm`) is derived from the Linux kernel and is licensed under the **GNU General Public License v2.0 only (`GPL-2.0-only`)**.
- **Corresponding Source:** Complete corresponding source code for the Linux kernel build and patches used by `unkernel` is available upstream at https://github.com/pithings/unkernel (and the upstream Linux kernel source repository). Any redistribution of OCI container images containing the `unkernel` package must preserve this notice and comply with GPL-2.0-only source-offer requirements for the kernel binary.
- **Alternative Runtime:** Dispatch supports `SANDBOX_RUNTIME=node`, which executes code in an isolated Node.js child process without loading `unkernel`.

## Temporal TypeScript SDK (`@temporalio/*`)
- **Upstream Repository:** https://github.com/temporalio/sdk-typescript
- **License:** MIT License

## libfx (`libfx`)
- **License:** Apache-2.0 / MIT (per package metadata in `node_modules/libfx/package.json`)

## PostgreSQL, Redis, MinIO, Temporal Server (Docker Compose services)
- Referenced as separate container images in `docker-compose.yml` and governed by their respective upstream licenses (PostgreSQL License, RSALv2/SSPLv1/AGPLv3, GNU AGPLv3, MIT).
