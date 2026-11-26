"use strict";
// compiled from src/server.ts
// header lines shift generated lines
function busy(ms) {
    const t = Date.now();
    while (Date.now() - t < ms);
}
function handle() {
    busy(300);
    return 1;
}
handle();
//# sourceMappingURL=server.js.map
