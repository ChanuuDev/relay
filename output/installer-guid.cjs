const fs = require("node:fs");
const { UUID } = require("builder-util-runtime");
const text = fs.readFileSync("desktop/electron-builder.yml", "utf8");
const id = /^appId:\s*(\S+)/m.exec(text)[1];
console.log(UUID.v5(id, UUID.parse("50e065bc-3134-11e6-9bab-38c9862bdaf3")));
