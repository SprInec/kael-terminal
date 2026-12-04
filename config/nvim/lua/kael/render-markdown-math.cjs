const { readFileSync } = require('node:fs')
const { rename, writeFile } = require('node:fs/promises')
const { createRequire } = require('node:module')
const path = require('node:path')

const [dependencyDirectory, outputDirectory] = process.argv.slice(2)
const localRequire = createRequire(path.join(dependencyDirectory, 'package.json'))
const katex = localRequire('katex')
const puppeteer = localRequire('puppeteer')

async function main() {
    const formulas = JSON.parse(readFileSync(0, 'utf8'))
    const styles = localRequire.resolve('katex/dist/katex.min.css')
    // Embed the font files so Chromium can render without network or file URL access.
    const css = readFileSync(styles, 'utf8').replace(/url\((fonts\/[\w.-]+)\)/g, (_, file) => {
        const contents = readFileSync(path.join(path.dirname(styles), file)).toString('base64')
        const extension = path.extname(file).slice(1)
        return `url(data:font/${extension};base64,${contents})`
    })
    const elements = []
    for (const { id, tex, display, color } of formulas) {
        if (!/^[a-f0-9]{64}$/.test(id) || !/^#[a-f0-9]{6}$/.test(color)) continue
        try {
            const html = katex.renderToString(tex, {
                displayMode: display, output: 'html', strict: 'ignore', trust: false,
            })
            elements.push(`<div id="${id}" class="${display ? 'display' : 'inline'}" style="color:${color}">${html}</div>`)
        } catch (error) {
            if (!(error instanceof katex.ParseError)) throw error
        }
    }
    if (!elements.length) return

    const executablePath = process.env.PUPPETEER_EXECUTABLE_PATH || '/usr/bin/google-chrome'
    const browser = await puppeteer.launch({ executablePath, headless: true })
    try {
        const page = await browser.newPage()
        await page.setViewport({ width: 1280, height: 720 })
        await page.setOfflineMode(true)
        await page.setContent(`<style>${css}
            body { margin: 0; }
            body > div { display: table; padding: 2px 3px; font-size: 23px; white-space: nowrap; }
            body > div.inline { font-size: 20px; }
            .katex-display { margin: 0; }
            </style>${elements.join('')}`)
        await page.evaluate(() => document.fonts.ready)

        for (const { id } of formulas) {
            const formula = await page.$(`[id="${id}"]`)
            if (!formula) continue
            const bounds = await formula.boundingBox()
            if (!bounds || bounds.width > 4096 || bounds.height > 1024) continue
            const png = await formula.screenshot({ omitBackground: true })
            const output = path.join(outputDirectory, `${id}.png`)
            const temporary = `${output}.${process.pid}`
            await writeFile(temporary, png)
            await rename(temporary, output)
        }
    } finally {
        await browser.close()
    }
}

main().catch(error => {
    process.stderr.write(`${error.message}\n`)
    process.exitCode = 1
})
