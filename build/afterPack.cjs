/**
 * electron-builder afterPack 钩子（仅 macOS 生效）。
 *
 * 未配置 Apple 开发者证书（mac.identity = null）时 electron-builder 会跳过签名，
 * 而 Apple Silicon 上未签名的 arm64 可执行文件会被系统直接拒绝运行。
 * 这里在打包 .app 之后、生成 dmg/zip 之前做一次 ad-hoc 签名：
 *   1. 先签随包附带的 API 可执行文件（Contents/api/app_macos*）
 *   2. 清理扩展属性（CI 解压 Electron 压缩包可能带 xattr，会导致 codesign 报
 *      "resource fork, Finder information, or similar detritus not allowed"）
 *   3. 再对整包做 --deep ad-hoc 签名
 */
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

function run(cmd, args, label) {
    try {
        execFileSync(cmd, args, { stdio: 'pipe' });
    } catch (err) {
        const out = [err.stdout, err.stderr]
            .filter(Boolean)
            .map((b) => String(b))
            .join('\n')
            .trim();
        const tail = out.split('\n').slice(-8).join(' | ').slice(0, 900);
        // 用 workflow command 输出到 Actions 注解，失败时能直接在注解里看到原因
        console.log(`::error title=${label}::${tail.replace(/%/g, '%25').replace(/\r?\n/g, ' ')}`);
        throw new Error(`${label} failed: ${tail}`);
    }
}

function sign(target) {
    run('codesign', ['--force', '--sign', '-', target], `codesign ${path.basename(target)}`);
}

module.exports = async (context) => {
    if (context.electronPlatformName !== 'darwin') return;

    const appOutDir = context.appOutDir;
    const productFilename = context.packager?.appInfo?.productFilename || 'Moe';
    const appPath = path.join(appOutDir, `${productFilename}.app`);
    if (!fs.existsSync(appPath)) {
        console.warn(`[afterPack] .app not found, skip ad-hoc signing: ${appPath}`);
        return;
    }

    // 清理扩展属性，避免 codesign 因 xattr 报错
    try {
        execFileSync('xattr', ['-cr', appPath], { stdio: 'pipe' });
    } catch (err) {
        console.warn('[afterPack] xattr cleanup warning:', err.message);
    }

    const apiDir = path.join(appPath, 'Contents', 'api');
    if (fs.existsSync(apiDir)) {
        for (const name of fs.readdirSync(apiDir)) {
            const file = path.join(apiDir, name);
            if (!fs.statSync(file).isFile()) continue;
            try {
                sign(file);
            } catch (err) {
                console.warn(`[afterPack] codesign api failed: ${name}: ${err.message}`);
            }
        }
    }

    console.log(`[afterPack] ad-hoc signing ${appPath}`);
    run('codesign', ['--force', '--deep', '--sign', '-', appPath], 'codesign app');
};
