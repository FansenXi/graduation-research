"""Package the verified Windows tree with wixl. All paths are per-user."""
import json
import re
import subprocess
import sys
import tempfile
import uuid
import xml.etree.ElementTree as xml
from pathlib import Path

upgrade = uuid.UUID('0e265cd6-ae3b-4847-bb08-4af183114f35')
def guid(key):
    return str(uuid.uuid5(upgrade, key)).upper()

def identifier(key):
    return 'M' + guid(key).replace('-', '')

def package(source, output):
    if output.exists():
        raise FileExistsError(output)
    version = json.loads((source/'resources/app/package.json').read_text())['version']
    # MSI compares three integers. Reserve 1.0.0 for the stable release.
    build = int(re.fullmatch(r'1\.0\.0-beta\.(\d+)', version)[1])
    wix = xml.Element('Wix', xmlns='http://schemas.microsoft.com/wix/2006/wi')
    add = xml.SubElement
    product = add(wix, 'Product', Id=guid('product/'+version), Name='Mailuo '+version,
                  Language='1033', Version=f'0.99.{build}', Manufacturer='Mailuo',
                  UpgradeCode=str(upgrade).upper())
    add(product, 'Package', InstallerVersion='500', Compressed='yes', InstallScope='perUser')
    add(product, 'MajorUpgrade', DowngradeErrorMessage='A newer version of Mailuo is already installed.')
    add(product, 'Media', Id='1', Cabinet='Mailuo.cab', EmbedCab='yes')
    root = add(product, 'Directory', Id='TARGETDIR', Name='SourceDir')
    local = add(root, 'Directory', Id='LocalAppDataFolder')
    programs = add(local, 'Directory', Id='Programs', Name='Programs')
    install = add(programs, 'Directory', Id='INSTALLDIR', Name='Mailuo')
    feature = add(product, 'Feature', Id='Client', Title='Mailuo', Level='1')
    def component(parent, key):
        cid = identifier('component/'+key)
        add(feature, 'ComponentRef', Id=cid)
        return add(parent, 'Component', Id=cid, Guid=guid(key), Win64='yes')

    def populate(directory, folder):
        for file in sorted(folder.iterdir()):
            path = file.relative_to(source).as_posix()
            if file.is_symlink():
                raise ValueError(path)
            if file.is_dir():
                populate(add(directory, 'Directory', Id=identifier(path), Name=file.name), file)
            else:
                add(component(directory, path), 'File', Id=identifier(path), Name=file.name,
                    Source=path, KeyPath='yes')
    populate(install, source)
    for folder in ['ProgramMenuFolder', 'DesktopFolder']:
        directory = add(root, 'Directory', Id=folder)
        shortcut = component(directory, folder)
        add(shortcut, 'Shortcut', Id=folder+'Link', Name='Mailuo',
            Target='[INSTALLDIR]Mailuo.exe', WorkingDirectory='INSTALLDIR')
        add(shortcut, 'RegistryValue', Root='HKCU', Key=r'Software\Mailuo\Desktop',
            Name=folder, Type='integer', Value='1', KeyPath='yes')
    with tempfile.TemporaryDirectory(dir=source.parent) as tmp:
        # wixl resolves File/@Source relative to the wxs.
        work = Path(tmp)
        for file in source.iterdir():
            (work/file.name).symlink_to(file)
        xml.ElementTree(wix).write(work/'setup.wxs', encoding='utf-8', xml_declaration=True)
        subprocess.run(['wixl','-a','x64','-o',str(output),'setup.wxs'], cwd=work, check=True)

if __name__ == '__main__':
    package(Path(sys.argv[1]).resolve(),Path(sys.argv[2]).resolve())
