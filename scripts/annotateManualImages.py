"""操作説明書用に、画面写真へ赤枠と番号を描き込む。python scripts/annotateManualImages.py で再生成する。"""
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont

DOCS = Path(__file__).resolve().parent.parent / "docs" / "images"
OUT = DOCS / "manual"
FONT = ImageFont.truetype("C:/Windows/Fonts/meiryob.ttc", 26)
RED = (220, 38, 38)

# 出力名: (元画像, [(左, 上, 右, 下, 番号), ...], 切り抜き範囲 or None)
SPECS = {
    "r1-open-form.png": ("power-outage-request/actual-main.png", [(358, 28, 492, 70, 1)], (157, 0, 1283, 460)),
    "r2-fill-form.png": ("manual/request-issue-buttons.png", [
        (195, 64, 505, 110, 1), (195, 142, 505, 189, 2), (195, 441, 505, 483, 3),
        (205, 498, 496, 547, 4), (584, 0, 1231, 332, 5), (195, 759, 505, 808, 6)], (150, 0, 1280, 900)),
    "r3-draft-save.png": ("manual/request-issue-buttons.png", [(195, 813, 505, 862, 1)], (150, 0, 1280, 900)),
    "m1-request-list.png": ("power-outage-request/actual-request-list.png", [
        (504, 28, 655, 70, 1), (214, 210, 735, 280, 2), (222, 340, 1218, 396, 3)], (157, 0, 1283, 450)),
    "m2-find-card.png": ("power-outage-request/actual-operation-requested.png", [
        (193, 174, 1044, 220, 1), (176, 254, 438, 438, 2)], (157, 0, 1283, 460)),
    "m3-control-modal.png": ("power-outage-request/actual-operation-requested-modal.png", [
        (745, 207, 1053, 243, 1), (387, 254, 788, 336, 2), (797, 254, 1053, 336, 3)], (340, 78, 1100, 500)),
    "m4-room-map.png": ("manual/room-map.png", [(834, 657, 974, 805, 1), (400, 638, 454, 747, 2), (688, 518, 726, 668, 2)], (216, 36, 1224, 864)),
    "m5-powered-off.png": ("power-outage-request/actual-operation-powered-off.png", [(387, 249, 788, 340, 1)], (340, 72, 1100, 500)),
    "m6-cancel-request.png": ("power-restoration/send-request-list.png", [
        (222, 348, 1218, 404, 1), (1043, 214, 1219, 259, 2)], (157, 0, 1283, 450)),
    "m7-returned-card.png": ("power-restoration/send-returned-filter.png", [(176, 254, 438, 438, 1)], (157, 0, 1283, 460)),
    "m8-restore-modal.png": ("power-restoration/send-operation-modal.png", [(387, 254, 788, 336, 1), (797, 254, 1053, 336, 2)], (340, 78, 1100, 500)),
    "m9-restored.png": ("power-restoration/send-complete.png", [(537, 120, 726, 146, 1), (176, 254, 438, 438, 2)], (157, 0, 1283, 460)),
    "x1-temp-return.png": ("manual/temp-returned.png", [
        (979, 414, 1062, 449, 1), (480, 352, 710, 384, 2), (993, 351, 1062, 386, 3)], (157, 0, 1283, 490)),
    "x2-partial-return.png": ("manual/partial-return.png", [
        (807, 213, 922, 260, 1), (245, 350, 1196, 451, 2), (1056, 464, 1206, 504, 3)], (157, 0, 1283, 720)),
    "x3-edit.png": ("manual/edit.png", [
        (851, 131, 914, 179, 1), (238, 484, 1174, 584, 2), (1078, 738, 1198, 778, 3)], (150, 0, 1280, 900)),
    "x4-reprint.png": ("manual/temp-returned.png", [(925, 213, 1039, 260, 1)], (157, 0, 1283, 300)),
    "x5-history-copy.png": ("manual/history.png", [(764, 128, 870, 172, 1), (1025, 260, 1137, 307, 2)], (150, 0, 1280, 410)),
    "a1-enter-admin.png": ("admin/user-mode.png", [(1112, 24, 1255, 74, 1)], (157, 0, 1283, 95)),
    "a2-admin-tab.png": ("admin/admin-full.png", [(655, 30, 767, 69, 1), (1123, 27, 1244, 69, 2)], (157, 0, 1283, 95)),
    "a3-equipment.png": ("admin/admin-full.png", [(203, 192, 705, 393, 1), (751, 260, 1128, 299, 2), (751, 319, 1048, 358, 3)], (190, 115, 1250, 405)),
    "a4-master.png": ("admin/admin-full.png", [(203, 488, 705, 784, 1), (733, 488, 1233, 784, 2)], (190, 412, 1250, 795)),
    "a5-groups.png": ("admin/admin-full.png", [(222, 1189, 529, 1230, 1), (203, 930, 545, 1180, 2), (573, 877, 1233, 1247, 3)], (190, 803, 1250, 1260)),
    "a6-print.png": ("admin/admin-full.png", [(203, 1343, 705, 1708, 1), (751, 1449, 1208, 1491, 2)], (190, 1268, 1250, 1722)),
    "a7-room-map.png": ("admin/admin-full.png", [(203, 1804, 705, 2022, 1), (751, 1852, 1096, 1893, 2)], (190, 1732, 1250, 2036)),
    "a8-kiosk-sleep.png": ("admin/admin-full.png", [(222, 2281, 710, 2521, 1), (745, 2329, 1212, 2528, 2), (222, 2589, 425, 2630, 3)], (190, 2046, 1250, 2665)),
    "a9-logs.png": ("admin/admin-full.png", [(203, 2744, 705, 3055, 1), (751, 2833, 962, 2874, 2), (751, 2891, 1214, 3035, 3), (203, 3082, 1233, 3480, 4)], (190, 2675, 1250, 3500)),
    "a10-modal-admin.png": ("admin/modal-admin.png", [(370, 610, 1070, 765, 1), (866, 788, 1072, 828, 2), (370, 788, 568, 828, 3)], (342, 540, 1098, 856)),
    "a11-map-register.png": ("admin/map.png", [(884, 444, 950, 482, 1), (1070, 810, 1212, 852, 2)], (216, 36, 1224, 864)),
    "d1-draft-list.png": ("maintenance-batch/maintenance-draft-list.png", [(36, 34, 640, 100, 1), (36, 150, 1034, 238, 2), (909, 38, 970, 80, 3)], None),
}


def annotate(src, boxes, crop):
    img = Image.open(DOCS / src).convert("RGB")
    draw = ImageDraw.Draw(img)
    for left, top, right, bottom, num in boxes:
        draw.rounded_rectangle((left, top, right, bottom), radius=10, outline=RED, width=5)
        cx, cy, r = max(left, 22), max(top, 22), 20
        draw.ellipse((cx - r, cy - r, cx + r, cy + r), fill=RED, outline="white", width=3)
        draw.text((cx, cy), str(num), font=FONT, fill="white", anchor="mm")
    return img.crop(crop) if crop else img


if __name__ == "__main__":
    for name, (src, boxes, crop) in SPECS.items():
        annotate(src, boxes, crop).save(OUT / name, optimize=True)
        print("saved", name)
