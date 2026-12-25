"""Derive the cơm niêu menu photo from the evening scene (lantern_night.webp)
so the dish shows the same cá kho tộ + canh chua everywhere it appears."""
import os
from PIL import Image
os.chdir(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..'))
src = Image.open('public/images/lantern_night.webp').convert('RGB')
box = (330, 296, 790, 756)  # square around the clay pot + canh chua bowl
src.crop(box).resize((560, 560), Image.LANCZOS).save('public/images/menu/com-nieu.webp', 'WEBP', quality=85)
print('wrote public/images/menu/com-nieu.webp from', src.size, box)
