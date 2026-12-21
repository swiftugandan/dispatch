import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

/** Alpine packages baked into the sandbox guest, so agents get real runtimes with no network. */
export const UNKERNEL_IMAGE_PACKAGES = ['python3', 'nodejs', 'npm', 'jq'] as const;

/**
 * Global npm packages baked in too. TypeScript projects need `tsc` to type-check, and the guest
 * has no network at run time to install it. Node's types match the guest's Node major version.
 */
export const UNKERNEL_IMAGE_NPM_PACKAGES = ['typescript@5', '@types/node@24'] as const;

const DISTRO_FILE = 'alpine.erofs';
/** The data disk as a gzipped sparse image of its used blocks, so it ships as ~100 MB, not 4 GiB. */
const DATA_DISK_ARCHIVE = 'data.kwsparse.gz';
const BLOCK_SIZE = 4096;

export interface UnkernelImage {
  /** Read-only Alpine root image. */
  distro: string;
  /** Data disk that holds the installed packages. Open it with `snapshot: true`. */
  dataDisk: string;
}

/** Writes `archive` (a gzipped sparse image) out as a sparse disk file, once per process. */
const materialized = new Map<string, Promise<string>>();

function materializeDataDisk(uk: typeof import('unkernel/node'), archive: string): Promise<string> {
  let ready = materialized.get(archive);
  if (!ready) {
    ready = (async () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dispatch-sandbox-image-'));
      try {
        const target = path.join(dir, 'data.img');
        await uk.createImageFromKwsparse(target, fs.readFileSync(archive));
        return target;
      } catch (err) {
        fs.rmSync(dir, { recursive: true, force: true });
        throw err;
      }
    })();
    // A failed unpack must not poison later sessions; let the next one retry.
    ready.catch(() => materialized.delete(archive));
    materialized.set(archive, ready);
  }
  return ready;
}

/**
 * The prebuilt guest image from `dir`, ready to boot, or null when it has not been built there.
 * The data disk is unpacked to a temporary file on first use.
 */
export async function prepareUnkernelImage(dir: string | undefined): Promise<UnkernelImage | null> {
  if (!dir) return null;
  const distro = path.join(dir, DISTRO_FILE);
  const archive = path.join(dir, DATA_DISK_ARCHIVE);
  if (!fs.existsSync(distro) || !fs.existsSync(archive)) return null;
  const uk = await import('unkernel/node');
  return { distro, dataDisk: await materializeDataDisk(uk, archive) };
}

/** Compacts a raw disk file into a gzipped sparse image, keeping only non-zero blocks. */
function compactDisk(uk: typeof import('unkernel/node'), diskPath: string, archivePath: string): void {
  const fd = fs.openSync(diskPath, 'r');
  try {
    const { size } = fs.fstatSync(fd);
    const chunk = Buffer.alloc(1024 * 1024);
    const blocks: Array<[number, Uint8Array]> = [];
    for (let offset = 0; offset < size; offset += chunk.length) {
      const read = fs.readSync(fd, chunk, 0, Math.min(chunk.length, size - offset), offset);
      for (let at = 0; at < read; at += BLOCK_SIZE) {
        const block = chunk.subarray(at, Math.min(at + BLOCK_SIZE, read));
        if (!uk.isZeroBlock(block)) blocks.push([(offset + at) / BLOCK_SIZE, Uint8Array.from(block)]);
      }
    }
    fs.writeFileSync(
      archivePath,
      zlib.gzipSync(uk.encodeKwsparse({ size, blockSize: BLOCK_SIZE, blocks }), { level: 9 }),
    );
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * Build the sandbox guest image: download the Alpine distro, boot it once with network access,
 * install {@link UNKERNEL_IMAGE_PACKAGES} onto a data disk, and shut down. At run time each
 * session boots this image with a throwaway overlay and no network, so sessions start with
 * Python and Node installed and cannot affect each other or the image.
 */
export async function buildUnkernelImage(
  dir: string,
  log: (message: string) => void = () => {},
): Promise<UnkernelImage> {
  const uk = await import('unkernel/node');
  fs.mkdirSync(dir, { recursive: true });

  const distro = path.join(dir, DISTRO_FILE);
  const workDisk = path.join(dir, 'data.work.img');
  log('fetching the Alpine distro image');
  fs.copyFileSync(await uk.fetchDistro('alpine'), distro);

  // The ES2022 lib has no WebAssembly global; Node provides it at run time.
  const wasm = (globalThis as unknown as { WebAssembly: { compile(bytes: Uint8Array): Promise<never> } })
    .WebAssembly;
  const kernelWasm = await wasm.compile(
    fs.readFileSync(fileURLToPath(import.meta.resolve('unkernel/unkernel.wasm'))),
  );
  const template = uk.bundledBoot(kernelWasm).datadisk;
  if (!template) throw new Error('This unkernel build carries no data disk template.');
  fs.rmSync(workDisk, { force: true });
  await uk.createImageFromKwsparse(workDisk, template);

  const vm = await uk.createKernel({
    distro,
    disks: [await uk.openDisk(workDisk)],
    net: uk.directBackend(),
    memoryMiB: 1024,
  });
  const sh = async (command: string): Promise<string> => {
    const result = await vm.exec('/bin/sh', ['-c', command], { user: 'root', timeout: 600_000 });
    const output = `${result.stdout}${result.stderr}`.trim();
    if (result.exitCode !== 0) {
      throw new Error(`"${command}" exited with ${result.exitCode}: ${output.slice(-400)}`);
    }
    return output;
  };
  try {
    // Alpine ships with only the main repository enabled; nodejs and npm live in community.
    await sh("sed 's#/main$#/community#' /etc/apk/repositories >> /etc/apk/repositories");
    log(`installing ${UNKERNEL_IMAGE_PACKAGES.join(', ')}`);
    await sh(`apk add --no-progress ${UNKERNEL_IMAGE_PACKAGES.join(' ')}`);
    log(`installing ${UNKERNEL_IMAGE_NPM_PACKAGES.join(', ')} with npm`);
    await sh(`npm install --global --no-fund --no-audit ${UNKERNEL_IMAGE_NPM_PACKAGES.join(' ')}`);
    // tsc includes every `node_modules/@types` folder in or above the project, and projects are
    // mounted at /workspace, so a root-level link gives every project Node's types.
    await sh('mkdir -p /node_modules && ln -sfn "$(npm root --global)/@types" /node_modules/@types');
    log(await sh('python3 --version && node --version && npm --version && tsc --version'));
    await vm.sync();
  } finally {
    vm.stop();
  }
  compactDisk(uk, workDisk, path.join(dir, DATA_DISK_ARCHIVE));
  fs.rmSync(workDisk, { force: true });
  const image = await prepareUnkernelImage(dir);
  if (!image) throw new Error('The sandbox image was not written.');
  return image;
}
