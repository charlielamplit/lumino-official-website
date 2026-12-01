"use strict";

const { parentPort, workerData } = require("node:worker_threads");
const { parseDocument } = require("./evidence-parse.js");

parseDocument({ ...workerData, bytes: Buffer.from(workerData.bytes) }).then(
  (parsed) => parentPort.postMessage({ parsed }),
  (error) => parentPort.postMessage({ code: error.manualReview ? error.code : null, failure: error.code || "PARSER_ERROR" }),
);
