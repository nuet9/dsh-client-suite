'use strict'
const fs = require('node:fs')
const receipt = process.env.STUDIO_ELECTRON_CHECK_RECEIPT
if (receipt && process.env.ELECTRON_RUN_AS_NODE === '1') {
  process.once('exit', code => {
    fs.writeFileSync(receipt + '.tmp', String(code))
    fs.renameSync(receipt + '.tmp', receipt)
  })
}
