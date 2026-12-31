/** @type {import('electron-builder').Configuration} */
export default {
    appId: 'cn.moe.music',
    productName: 'Moe',
    copyright: '© 2024 MoeKoe',
    compression: 'normal',
    npmRebuild: false,
    nodeGypRebuild: false,
    directories: {
        output: 'dist_mac'
    },
    files: [
        'dist/**/*',
        'electron/**/*',
        'package.json',
        '!electron/extensions/**',
        '!electron/services/updater.js'
    ],
    extraResources: [
        {
            from: 'build/icons/',
            to: 'icons/',
            filter: ['**/*']
        }
    ],
    extraFiles: [
        {
            from: 'api/bin',
            to: 'api/',
            filter: ['app_macos', 'app_macos_arm64']
        },
        {
            from: 'public/assets',
            to: 'assets'
        }
    ],
    icon: 'build/icons/icon.icns',
    protocols: [
        {
            name: 'Moe Protocol',
            schemes: ['moekoe']
        }
    ],
    afterPack: 'build/afterPack.cjs',
    mac: {
        icon: 'build/icons/icon.icns',
        category: 'public.app-category.music',
        target: [
            {
                target: 'dmg',
                arch: ['x64', 'arm64']
            },
            {
                target: 'zip',
                arch: ['x64', 'arm64']
            }
        ],
        artifactName: 'Moe-v${version}-${arch}.${ext}',
        identity: null,
        hardenedRuntime: false,
        x64ArchFiles: '*'
    },
    dmg: {
        sign: false,
        title: 'Moe ${version}'
    }
};
