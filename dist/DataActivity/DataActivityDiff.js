"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.dataActivityChanges = exports.DataActivityEventLimitError = exports.applyDataActivityTextPatch = exports.createDataActivityTextPatch = void 0;
const crypto_1 = require("crypto");
const isEqual_1 = __importDefault(require("lodash/isEqual"));
const isPlainObject_1 = __importDefault(require("lodash/isPlainObject"));
const DataActivityLimits_1 = require("./DataActivityLimits");
const hash = (value) => (0, crypto_1.createHash)("sha256").update(value).digest("hex");
/** Bounded Myers diff. Large rewrites fall back to one trimmed replacement. */
function createDataActivityTextPatch(before, after) {
    return textPatch(before, after, { remaining: 65536 });
}
exports.createDataActivityTextPatch = createDataActivityTextPatch;
/** Bound search work across the entire event. A trimmed single edit is still reversible. */
function textPatch(before, after, work) {
    var _a, _b, _c, _d, _e, _f, _g;
    const originalA = Array.from(before), originalB = Array.from(after);
    let start = 0, end = 0;
    while (start < originalA.length && start < originalB.length && originalA[start] === originalB[start])
        start++;
    while (end < originalA.length - start && end < originalB.length - start
        && originalA[originalA.length - end - 1] === originalB[originalB.length - end - 1])
        end++;
    const offsetBase = originalA.slice(0, start).join("").length;
    const a = originalA.slice(start, originalA.length - end), b = originalB.slice(start, originalB.length - end);
    const alphabet = work.remaining > 0 ? new Set(a) : undefined;
    const canShareText = alphabet && a.length && b.length && b.some(character => alphabet.has(character));
    const trace = [];
    let frontier = new Map([[1, 0]]);
    let steps;
    search: for (let distance = 0; canShareText && distance <= Math.min(a.length + b.length, 256); distance++) {
        // Each layer copies the previous frontier and visits distance + 1 diagonals.
        work.remaining -= frontier.size + distance + 1;
        if (work.remaining < 0)
            break;
        trace.push(new Map(frontier));
        for (let diagonal = -distance; diagonal <= distance; diagonal += 2) {
            let x = diagonal === -distance || (diagonal !== distance &&
                ((_a = frontier.get(diagonal - 1)) !== null && _a !== void 0 ? _a : -1) < ((_b = frontier.get(diagonal + 1)) !== null && _b !== void 0 ? _b : -1))
                ? (_c = frontier.get(diagonal + 1)) !== null && _c !== void 0 ? _c : 0 : ((_d = frontier.get(diagonal - 1)) !== null && _d !== void 0 ? _d : 0) + 1;
            let y = x - diagonal;
            while (x < a.length && y < b.length && a[x] === b[y]) {
                if (--work.remaining < 0)
                    break search;
                x++;
                y++;
            }
            frontier.set(diagonal, x);
            if (x < a.length || y < b.length)
                continue;
            steps = [];
            for (let d = distance; d >= 0; d--) {
                const previous = trace[d], k = x - y;
                const previousK = k === -d || (k !== d && ((_e = previous.get(k - 1)) !== null && _e !== void 0 ? _e : -1) < ((_f = previous.get(k + 1)) !== null && _f !== void 0 ? _f : -1)) ? k + 1 : k - 1;
                const previousX = (_g = previous.get(previousK)) !== null && _g !== void 0 ? _g : 0, previousY = previousX - previousK;
                while (x > previousX && y > previousY)
                    steps.push({ kind: "equal", value: a[--x] }), y--;
                if (d > 0) {
                    if (x === previousX)
                        steps.push({ kind: "add", value: b[--y] });
                    else
                        steps.push({ kind: "remove", value: a[--x] });
                }
            }
            steps.reverse();
            break search;
        }
    }
    const edits = [];
    if (steps) {
        let offset = offsetBase, edit;
        for (const step of steps) {
            if (step.kind === "equal") {
                offset += step.value.length;
                edit = undefined;
                continue;
            }
            if (!edit) {
                edit = { offset, removed: "", inserted: "" };
                edits.push(edit);
            }
            if (step.kind === "remove") {
                edit.removed += step.value;
                offset += step.value.length;
            }
            else
                edit.inserted += step.value;
        }
    }
    else {
        edits.push({ offset: offsetBase, removed: a.join(""), inserted: b.join("") });
    }
    return { version: 1, beforeLength: before.length, afterLength: after.length, beforeHash: hash(before), afterHash: hash(after), edits };
}
function applyDataActivityTextPatch(value, patch, reverse = false) {
    if (patch.version !== 1 || hash(value) !== (reverse ? patch.afterHash : patch.beforeHash))
        throw new Error("DataActivity text patch base does not match.");
    let position = 0, shift = 0, result = "";
    for (const edit of patch.edits) {
        const offset = edit.offset + (reverse ? shift : 0);
        const removed = reverse ? edit.inserted : edit.removed, inserted = reverse ? edit.removed : edit.inserted;
        if (offset < position || value.slice(offset, offset + removed.length) !== removed)
            throw new Error("Invalid DataActivity text patch.");
        result += value.slice(position, offset) + inserted;
        position = offset + removed.length;
        shift += edit.inserted.length - edit.removed.length;
    }
    result += value.slice(position);
    if (hash(result) !== (reverse ? patch.beforeHash : patch.afterHash))
        throw new Error("Invalid DataActivity text patch result.");
    return result;
}
exports.applyDataActivityTextPatch = applyDataActivityTextPatch;
class DataActivityEventLimitError extends DataActivityLimits_1.DataActivityLimitError {
}
exports.DataActivityEventLimitError = DataActivityEventLimitError;
function dataActivityChanges(before, after, threshold, maxChanges = 100, maxTextDiffLength = 16 * 1024, maxEventBytes = 64 * 1024) {
    const work = { remaining: 65536 };
    const budget = new DataActivityLimits_1.DataActivityBudget(maxEventBytes);
    const add = (change) => {
        try {
            budget.check(change);
        }
        catch (error) {
            if (!(error instanceof DataActivityLimits_1.DataActivityLimitError))
                throw error;
            throw new DataActivityEventLimitError("Activity payload limit.");
        }
        changes.push(change);
    };
    const changes = [];
    const visit = (left, right, path, hasLeft = true, hasRight = true) => {
        if (hasLeft && hasRight && (0, isEqual_1.default)(left, right))
            return;
        if (changes.length >= maxChanges)
            throw new DataActivityLimits_1.DataActivityLimitError("Activity changes limit.");
        if (hasLeft && hasRight && (((0, isPlainObject_1.default)(left) && (0, isPlainObject_1.default)(right)) || (Array.isArray(left) && Array.isArray(right)))) {
            for (const key of new Set([...Object.keys(left), ...Object.keys(right)])) {
                visit(left[key], right[key], [...path, Array.isArray(left) ? Number(key) : key], Object.prototype.hasOwnProperty.call(left, key), Object.prototype.hasOwnProperty.call(right, key));
            }
        }
        else if (typeof left === "string" && typeof right === "string" && Math.max(left.length, right.length) >= threshold
            && Math.max(left.length, right.length) <= maxTextDiffLength) {
            add({ path, kind: "text", patch: textPatch(left, right, work) });
        }
        else {
            add(Object.assign(Object.assign({ path, kind: !hasLeft ? "add" : !hasRight ? "remove" : "replace" }, (hasLeft ? { before: left } : {})), (hasRight ? { after: right } : {})));
        }
    };
    visit(before, after, []);
    return changes;
}
exports.dataActivityChanges = dataActivityChanges;
