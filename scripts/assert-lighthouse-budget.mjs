import { readFile } from "node:fs/promises"

const reportPaths = process.argv.slice(2)
if (reportPaths.length === 0) {
  throw new Error("Usage: node scripts/assert-lighthouse-budget.mjs /path/to/lighthouse.json [more reports...]")
}

// With several reports (repeated runs of the same build), each category is
// judged on its median score to smooth out runner noise.
const reports = await Promise.all(reportPaths.map(async (reportPath) => JSON.parse(await readFile(reportPath, "utf8"))))
const thresholds = {
  performance: 0.9,
  accessibility: 0.95,
  "best-practices": 0.95,
  seo: 0.95,
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2
}

const failures = []
for (const [category, minimum] of Object.entries(thresholds)) {
  const scores = reports.map((report) => report.categories?.[category]?.score)
  if (scores.some((score) => typeof score !== "number")) {
    failures.push(`${category} score missing`)
    continue
  }

  const score = median(scores)
  const scoreText = Math.round(score * 100)
  const minimumText = Math.round(minimum * 100)
  const runsText = scores.length > 1 ? ` [runs: ${scores.map((value) => Math.round(value * 100)).join(", ")}]` : ""
  console.log(`${category}: ${scoreText} (minimum ${minimumText})${runsText}`)
  if (score < minimum) {
    failures.push(`${category} scored ${scoreText}; expected at least ${minimumText}`)
  }
}

if (failures.length > 0) {
  throw new Error(`Lighthouse budget failed:\n${failures.join("\n")}`)
}
