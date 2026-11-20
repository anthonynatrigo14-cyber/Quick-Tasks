// Vercel detects this root-level Express entry point and runs it as a function.
require("express");
module.exports = require("./backend/server");
