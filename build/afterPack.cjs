const fs = require('fs');
const path = require('path');
const resedit = require('resedit');

exports.default = async function afterPack(context) {
  if (context.electronPlatformName !== 'win32') return;

  const appOutDir = context.appOutDir;
  const appInfo = context.packager.appInfo;
  const productFilename = appInfo.productFilename;
  const productName = appInfo.productName;
  const version = appInfo.version;
  const exePath = path.join(appOutDir, `${productFilename}.exe`);
  const icoPath = path.resolve(__dirname, 'icon.ico');

  if (!fs.existsSync(exePath) || !fs.existsSync(icoPath)) return;

  const exe = resedit.NtExecutable.from(fs.readFileSync(exePath));
  const res = resedit.NtExecutableResource.from(exe);

  const iconFile = resedit.Data.IconFile.from(fs.readFileSync(icoPath));
  const iconGroups = resedit.Resource.IconGroupEntry.fromEntries(res.entries);
  const iconGroupId = iconGroups.length > 0 ? iconGroups[0].id : 1;
  const iconLang = iconGroups.length > 0 ? iconGroups[0].lang : 1033;

  resedit.Resource.IconGroupEntry.replaceIconsForResource(
    res.entries,
    iconGroupId,
    iconLang,
    iconFile.icons.map((item) => item.data)
  );

  const viList = resedit.Resource.VersionInfo.fromEntries(res.entries);
  if (viList.length > 0) {
    const vi = viList[0];
    const langs = vi.getAllLanguagesForStringValues();
    const langObj = langs.length > 0 ? langs[0] : { lang: 1033, codepage: 1200 };
    vi.setFileVersion(version, langObj.lang);
    vi.setProductVersion(version, langObj.lang);
    vi.setStringValues(langObj, {
      FileDescription: productName,
      ProductName: productName,
      FileVersion: version,
      ProductVersion: version,
      InternalName: `${productFilename}.exe`,
      OriginalFilename: `${productFilename}.exe`,
    });
    vi.outputToResourceEntries(res.entries);
  }

  res.outputResource(exe);
  const outBuf = Buffer.from(exe.generate());
  // Windows Defender or electron-builder's asar integrity step may briefly lock the .exe right before write
  for (let attempt = 0; attempt < 10; attempt++) {
    try {
      fs.writeFileSync(exePath, outBuf);
      return;
    } catch (err) {
      if ((err.code === 'EBUSY' || err.code === 'EPERM') && attempt < 9) {
        await new Promise((r) => setTimeout(r, 400));
        continue;
      }
      throw err;
    }
  }
};
