import { readFileSync, writeFileSync, renameSync, fsyncSync, openSync, closeSync } from "node:fs";
// Local reference anchor: separate file, monotonic seq, atomic rename.
// NOT independent trust: same filesystem/admin can roll back. UNPROVEN H21.
class FileFreshnessAnchor {
    #path;
    constructor(path) { this.#path = path; }
    read() {
        try { return JSON.parse(readFileSync(this.#path, "utf8")); }
        catch { return null; }
    }
    write(value) {
        const cur = this.read();
        const seq = typeof value === "object" ? value.revocationSeq : value;
        const curSeq = cur && typeof cur === "object" ? cur.revocationSeq : cur;
        if (curSeq !== null && curSeq !== undefined && seq < curSeq) {
            throw new Error("anchor-rollback-refused");
        }
        const tmp = this.#path + ".tmp";
        writeFileSync(tmp, JSON.stringify(value));
        const fd = openSync(tmp, "r"); fsyncSync(fd); closeSync(fd);
        renameSync(tmp, this.#path);
    }
}
export { FileFreshnessAnchor };
