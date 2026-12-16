import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";

/** A separate process releases the compiler AST before runtime copies and bundling. */
async function compile({projectRoot, tsconfig, outDir, buildRoot, root, stagingDir}: Record<string, string>) {
    const ts = require(require.resolve("typescript", {paths: [projectRoot, __dirname]}));
    const scope = crypto.createHash("sha256").update(tsconfig).digest("hex").slice(0, 24);
    const cache = path.join(root, "typescript", scope), output = path.join(cache, "output");
    const loaded = ts.readConfigFile(tsconfig, ts.sys.readFile);
    const parsed = ts.parseJsonConfigFileContent(loaded.config || {}, ts.sys, path.dirname(tsconfig), undefined, tsconfig);
    if (parsed.options.noEmit) throw new Error("Build compilation requires emitted output; remove noEmit from the build configuration.");
    // Resolve the original project before redirecting output. Otherwise allowJs
    // projects accidentally compile their previous build into build/build/.
    const inside = (parent: string, file: string) => file === parent || file.startsWith(parent + path.sep);
    // Compact runners may place the source checkout inside the shared cache root.
    const generated = [outDir, buildRoot, inside(root, projectRoot) ? cache : root, parsed.options.outDir].filter(Boolean);
    const files = parsed.fileNames.filter((file: string) => !generated.some(directory => inside(directory, file)));
    // With no explicit rootDir a change to the roots can move every emitted file.
    const key = crypto.createHash("sha256").update(JSON.stringify([
        "incremental-outputs-v2", parsed.options.rootDir ? undefined : files,
        parsed.options, parsed.projectReferences, ts.version,
    ])).digest("hex");
    const manifest = path.join(cache, "outputs.json");
    const outputs = new Map<string, string>();
    let reusable = false;
    try {
        const previous = JSON.parse(await fsp.readFile(manifest, "utf8"));
        if (previous.key === key && fs.existsSync(path.join(cache, "build.tsbuildinfo"))) {
            reusable = previous.outputs.length > 0 && previous.outputs.every(([relative, source]: [string, string]) => {
                const file = path.resolve(output, relative);
                if (!inside(output, file) || typeof source !== "string" || !fs.lstatSync(file).isFile()) return false;
                outputs.set(file, source);
                return true;
            });
        }
    } catch {
        // An incomplete cache is a miss. Never emit a partial release from it.
    }
    if (!reusable) {
        outputs.clear();
        await fsp.rm(cache, {recursive: true, force: true});
    }
    await fsp.mkdir(output, {recursive: true});
    console.log(`[webframez] TypeScript cache: ${reusable ? "reuse" : "cold"} (${files.length} source files)`);
    try {
        const options = {...parsed.options, outDir: output, incremental: true, tsBuildInfoFile: path.join(cache, "build.tsbuildinfo")};
        const host = ts.createIncrementalCompilerHost(options);
        // JavaScript scripts may require the previous build for smoke checks.
        // Do not let those imports pull generated code and a second dependency
        // tree back into compilation. The last good output remains untouched.
        const hidden = (file: string) => file !== options.tsBuildInfoFile && generated.some(directory => inside(directory, path.resolve(file)));
        for (const name of ["fileExists", "directoryExists", "readFile"] as const) {
            const original = host[name]?.bind(host);
            if (original) host[name] = (file: string) => hidden(file) ? (name === "readFile" ? undefined : false) : original(file);
        }
        const builder = ts.createIncrementalProgram({rootNames: files, options, host, projectReferences: parsed.projectReferences});
        const diagnostics = [...(loaded.error ? [loaded.error] : []), ...parsed.errors, ...builder.getOptionsDiagnostics(), ...builder.getGlobalDiagnostics(), ...builder.getSyntacticDiagnostics(), ...builder.getSemanticDiagnostics()];
        if (diagnostics.length) console.error(ts.formatDiagnosticsWithColorAndContext(diagnostics, {getCanonicalFileName: (name: string) => name, getCurrentDirectory: () => projectRoot, getNewLine: () => "\n"}));
        if (diagnostics.some((entry: any) => entry.category === ts.DiagnosticCategory.Error)) throw new Error("tsc exited with code 1");
        // An incremental emit leaves old JS, declarations and maps behind. Only
        // publish outputs still owned by a source in this program, including imports.
        const program = builder.getProgram();
        const active = new Set<string>();
        for (const source of program.getSourceFiles()) {
            if (!source.isDeclarationFile && !program.isSourceFileFromExternalLibrary(source)) active.add(path.resolve(source.fileName));
        }
        for (const [file, source] of outputs) {
            if (!active.has(source)) {
                await fsp.unlink(file);
                outputs.delete(file);
            }
        }
        // Invalidate before changing output so an interrupted emit cannot be reused.
        await fsp.rm(manifest, {force: true});
        let cacheable = true;
        const emitted = builder.emit(undefined, (file: string, text: string, bom: boolean, onError: any, sources: any, data: any) => {
            const target = path.resolve(file);
            if (inside(output, target)) {
                const source = sources?.length === 1 && path.resolve(sources[0].fileName);
                if (!source || !active.has(source)) cacheable = false;
                outputs.set(target, source || "");
            }
            host.writeFile(file, text, bom, onError, sources, data);
        });
        if (emitted.diagnostics?.length) {
            console.error(ts.formatDiagnosticsWithColorAndContext(emitted.diagnostics, {getCanonicalFileName: (name: string) => name, getCurrentDirectory: () => projectRoot, getNewLine: () => "\n"}));
            if (emitted.diagnostics.some((entry: any) => entry.category === ts.DiagnosticCategory.Error)) throw new Error("tsc exited with code 1");
        }
        if (emitted.emitSkipped) throw new Error("tsc exited without emitting output");
        await fsp.cp(output, stagingDir, {
            recursive: true,
            mode: fs.constants.COPYFILE_FICLONE,
            filter: file => outputs.has(file) || fs.lstatSync(file).isDirectory(),
        });
        if (cacheable) {
            const entries = Array.from(outputs, ([file, source]) => [path.relative(output, file), source]);
            await fsp.writeFile(manifest, JSON.stringify({key, outputs: entries}));
        }
    } catch (error) {
        await fsp.rm(cache, {recursive: true, force: true});
        throw error;
    }

}

if (require.main === module) {
    compile(JSON.parse(process.argv[2])).catch(error => {
        console.error(error?.stack || error);
        process.exitCode = 1;
    });
}
