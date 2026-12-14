/**
 * EAP's per-instance limits - `memoryLimitMb` and `cpuLimit` on an application - read, written and
 * explained the same way wherever they appear.
 *
 * The rules are the server's ({@link https://github.com/ Entity::EAP::LimitRefusal} and
 * `CpuLimitRefusal`) and the spellings are the CLI's - `512M`, `2G`, `1.5G` - so what this accepts is
 * what `set-application-limits` accepts. A port of euclid-rui's `ResourceLimits.qml`, which exists for
 * the same reason: the figure a person types and the figure the server stores are not the same thing,
 * and the conversion between them should not be written once per dialog.
 */

/**
 * Below these nothing starts, which is why they are floors rather than warnings: a JVM reserves more
 * than 64 MiB before it loads a class, and a cgroup's `cpu.max` cannot be given less than 1 ms of a
 * 100 ms period. Zero is always allowed and means no limit.
 */
export const MINIMUM_MEMORY_MB = 64;
export const MINIMUM_CPU = 0.01;

/**
 * What the worker hands a JVM running under an enforced limit, unless the application sizes its own
 * heap - `euclid.worker.java-max-ram-percent` in euclid-wrk(8).
 */
export const JAVA_MAX_RAM_PERCENT = 75;

/** `512`, `512M`, `2G`, `1.5G`, `2048 MiB` into MiB. Empty is 0 - no limit - and nonsense is NaN. */
export function parseMemory(text: string): number {
    const trimmed = String(text ?? '').trim().toUpperCase().replace(/\s+/g, '');
    if (trimmed.length === 0) {
        return 0;
    }
    const match = /^(\d+(?:\.\d+)?)(M|MB|MIB|G|GB|GIB)?$/.exec(trimmed);
    if (!match) {
        return Number.NaN;
    }
    const value = Number(match[1]);
    const giga = match[2] !== undefined && match[2].charAt(0) === 'G';
    return Math.round(giga ? value * 1024 : value);
}

/** Empty is 0 - no limit - and anything that is not a number of cores is NaN. */
export function parseCpu(text: string): number {
    const trimmed = String(text ?? '').trim();
    if (trimmed.length === 0) {
        return 0;
    }
    return /^\d+(?:\.\d+)?$/.test(trimmed) ? Number(trimmed) : Number.NaN;
}

/** Why a memory limit would be refused, in the server's own terms, or empty if it would not be. */
export function memoryProblem(mb: number): string {
    if (Number.isNaN(mb)) {
        return 'The memory limit has to be a size: 512, 512M, 2G or 1.5G. Empty or 0 for none.';
    }
    if (mb < 0) {
        return 'The memory limit cannot be negative.';
    }
    if (mb > 0 && mb < MINIMUM_MEMORY_MB) {
        return `A memory limit below ${MINIMUM_MEMORY_MB} MiB kills every instance on start. 0 removes the limit.`;
    }
    return '';
}

export function cpuProblem(cores: number): string {
    if (Number.isNaN(cores)) {
        return 'The CPU limit has to be a number of cores: 0.5, 1.5, 4. Empty or 0 for none.';
    }
    if (cores < 0) {
        return 'The CPU limit cannot be negative.';
    }
    if (cores > 0 && cores < MINIMUM_CPU) {
        return `A CPU limit below ${MINIMUM_CPU} cores cannot be enforced. 0 removes the limit.`;
    }
    return '';
}

/** What goes back into a field: `2G` for whole GiB, MiB otherwise, empty for no limit. */
export function memoryInput(mb: number): string {
    const value = Number(mb);
    if (!(value > 0)) {
        return '';
    }
    return value % 1024 === 0 ? `${value / 1024}G` : `${value}M`;
}

/** For reading: `2 GiB`, `1.5 GiB`, `512 MiB`, `none`. */
export function memoryText(mb: number): string {
    const value = Number(mb);
    if (!(value > 0)) {
        return 'none';
    }
    if (value >= 1024) {
        const giga = value / 1024;
        return `${Number.isInteger(giga) ? giga : Number(giga.toFixed(2))} GiB`;
    }
    return `${value} MiB`;
}

export function cpuText(cores: number): string {
    const value = Number(cores);
    if (!(value > 0)) {
        return 'none';
    }
    return `${value} ${value === 1 ? 'core' : 'cores'}`;
}

/** Both together, for a value on a page: `2 GiB · 1.5 cores`, `2 GiB`, `none`. */
export function limitsSummary(mb: number, cores: number): string {
    const parts: string[] = [];
    if (Number(mb) > 0) {
        parts.push(memoryText(mb));
    }
    if (Number(cores) > 0) {
        parts.push(cpuText(cores));
    }
    return parts.length > 0 ? parts.join(' · ') : 'none';
}

/** Whether a runtime is a JVM, which is what decides whether the heap note below applies. */
export function isJavaRuntime(runtime: string): boolean {
    const name = String(runtime ?? '').toUpperCase();
    return name === 'JAVA' || name === 'JAVA21' || name === 'JAVA25';
}
