import base64, glob, json, os, re, sys
os.chdir(os.path.dirname(os.path.abspath(__file__)))
def uri(p):
    return 'data:image/webp;base64,' + base64.b64encode(open(p, 'rb').read()).decode()
imgs = {}
for p in glob.glob('images/*.webp') + glob.glob('images/menu/*.webp'):
    imgs[p[len('images/'):-len('.webp')]] = uri(p)
html = open('index.html').read()
css = open('style.css').read()
js = open('app.js').read()
sub = lambda s: re.sub(r'images/([\w/]+)\.webp', lambda m: imgs[m.group(1)], s)
css, html = sub(css), sub(html)
html = re.sub(r'<link[^>]+style\.css[^>]*>', lambda m: '<style>' + css + '</style>', html)
pre = 'window.IMG=' + json.dumps(imgs) + ';\n'
html = re.sub(r'<script[^>]+app\.js[^>]*></script>', lambda m: '<script>' + pre + js.replace('</script', '<\\/script') + '</script>', html)
assert 'style.css' not in html and 'app.js"' not in html
out = sys.argv[1]
open(out, 'w').write(html)
print(out, round(len(html) / 1e6, 2), 'MB', len(imgs), 'images')
