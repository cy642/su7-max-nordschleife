const fs = require('node:fs');
const path = require('node:path');
const esbuild = require('esbuild');
const root = __dirname;
const src = path.join(root, 'src');
const encodedCar = fs.readFileSync(path.join(src,'su7.glb')).toString('base64');
fs.writeFileSync(path.join(src, 'model-data.js'), 'export default "' + encodedCar + '";');
const build = esbuild.buildSync({entryPoints:[path.join(src,'game.js')], bundle:true, loader:{'.mp3':'base64'}, minify:true, write:false, format:'iife', target:'es2022', legalComments:'inline'});
const script = build.outputFiles[0].text.replace(/<\/script/gi,'<\\/script');
const shell = fs.readFileSync(path.join(src, 'shell.html'),'utf8').replace('__BUNDLE__',()=>script);
const notice = fs.readFileSync(path.join(root,'node_modules/three/LICENSE'),'utf8');
const networkNotices = ['peerjs/LICENSE','peerjs-js-binarypack/LICENSE','webrtc-adapter/LICENSE.md',
  'eventemitter3/LICENSE','sdp/LICENSE','@msgpack/msgpack/LICENSE'].map(file =>
  file.split('/LICENSE')[0]+'\n'+fs.readFileSync(path.join(root,'node_modules',file),'utf8')).join('\n\n');
const license = (id,text) => '<script type="text/plain" id="'+id+'-license">'+text.replace(/<\/script/gi,'<\\/script')+'</script>';
fs.writeFileSync(path.join(root,'index.html'), shell.replace('</body>',()=>
  license('three',notice)+license('network',networkNotices)+'</body>'));
