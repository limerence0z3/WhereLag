"""用 DB-IP Lite 離線資料庫，從 IP 查出電信業者與縣市。

- 查詢完全在伺服器本機進行，IP 不會傳給任何第三方，也不會存進資料庫。
- DB-IP Lite 授權 CC BY 4.0，網頁上必須附上 DB-IP 的來源連結。
- IP 定位本來就不準（行動網路、固定制 IP 常被定在臺北），所以畫面上要標示「依 IP 推估，可能不準」。

2026-12 版資料的觀察（檢查腳本的結果記在 backend/data/README.md）：
- 台灣的「subdivision」（一級行政區）幾乎都只寫 Taiwan，少數寫 Taipei、Kaohsiung，無法分出縣市
- 「city」欄位比較細（共 140 個名稱），有些是縣市、有些是區或村里，所以用下面的對照表換成縣市
- 資料庫沒有繁體中文名稱，縣市與電信業者的中文名稱由我們自己對照
"""

from dataclasses import dataclass
from pathlib import Path

import maxminddb

# 縣市對照表：DB-IP 的英文城市名稱 → 縣市。
# 依照每個名稱在資料庫裡的經緯度逐一確認；位置在縣市交界、無法確定的名稱不放（例如 Dinglaoxu、
# Huotankeng），查不到就只顯示「臺灣」。
CITY_TO_COUNTY = {
    # 臺北市
    "Taipei": "臺北市", "Taipei City": "臺北市", "Neihu District": "臺北市", "Daan": "臺北市",
    "Xiawanzi": "臺北市", "Xiatayou": "臺北市", "Muzha": "臺北市", "Dazhi": "臺北市",
    "Fenjihu": "臺北市", "Gongguan": "臺北市", "Sifenli": "臺北市", "Zhulunli": "臺北市",
    "Shanzijiao": "臺北市", "Poxin": "臺北市", "Gangqian": "臺北市", "Xiazhuangzi": "臺北市",
    "Gouzikou": "臺北市", "Ximen": "臺北市", "Kanzijiao": "臺北市", "Chengzhong": "臺北市",
    "Zhouzi": "臺北市", "Xianeibu": "臺北市", "Qingque": "臺北市", "Long’anpo": "臺北市",
    # 新北市
    "New Taipei City": "新北市", "Banqiao District": "新北市", "Yingge District": "新北市",
    "Xindian District": "新北市", "Shulin District": "新北市", "Danshui": "新北市",
    "Xizhi District": "新北市", "Shimen District": "新北市", "Sanxia District": "新北市",
    "Tuniugou": "新北市", "Sanzhong": "新北市", "Shiding District": "新北市",
    "Sanzhi District": "新北市", "Jiufen": "新北市", "Wulai District": "新北市",
    "Cailiao": "新北市", "Dingliaokeng": "新北市", "Pinglin District": "新北市",
    "Erbazhang": "新北市", "Da’anliao": "新北市", "Zhuwei": "新北市", "Shehouding": "新北市",
    "Nanjing": "新北市", "Fanziyuan": "新北市",
    # 基隆市
    "Keelung": "基隆市",
    # 桃園市
    "Taoyuan": "桃園市", "Neili": "桃園市", "Daxi": "桃園市", "Bade District": "桃園市",
    "Shenzhen": "桃園市",  # 名稱奇怪，但經緯度在桃園楊梅、平鎮一帶
    "Luzhu": "桃園市", "Lücuo": "桃園市", "Zhongli District": "桃園市",
    "Yangmei District": "桃園市", "Longtan District": "桃園市",
    # 新竹市、新竹縣
    "Hsinchu": "新竹市",
    "Zhubei": "新竹縣", "Zhudong": "新竹縣", "Emei": "新竹縣", "Wufeng": "新竹縣",
    # 苗栗縣
    "Miaoli": "苗栗縣", "Toufen Township": "苗栗縣", "Zhuolan": "苗栗縣",
    # 臺中市
    "Taichung": "臺中市", "Buzi": "臺中市", "Fengyuan": "臺中市", "Xizhou": "臺中市",
    "Wufeng District": "臺中市", "Dali": "臺中市", "Xinli": "臺中市", "Liuchuan": "臺中市",
    # 彰化縣
    "Changhua": "彰化縣", "Zhongliao": "彰化縣", "Yuanlin": "彰化縣", "Xihu": "彰化縣",
    "Erlin": "彰化縣", "Yongjing": "彰化縣", "Tianzhong": "彰化縣", "Shetou": "彰化縣",
    "Pitou": "彰化縣", "Ershui": "彰化縣", "Beidou": "彰化縣", "Tianwei": "彰化縣",
    "Xianxi": "彰化縣", "Dacun": "彰化縣",
    # 南投縣
    "Nantou City": "南投縣", "Puli": "南投縣", "Caotun": "南投縣", "Lugu": "南投縣",
    "Zhongxing New Village": "南投縣", "Zhushan": "南投縣",
    # 雲林縣
    "Douliu": "雲林縣", "Erlun": "雲林縣", "Beigang": "雲林縣", "Citong": "雲林縣",
    "Xiluo": "雲林縣", "Linnei": "雲林縣", "Dounan": "雲林縣",
    # 嘉義市、嘉義縣
    "Chiayi City": "嘉義市",
    "Taibao": "嘉義縣", "Xingang": "嘉義縣", "Budai": "嘉義縣", "Dongshi": "嘉義縣",
    "Minxiong": "嘉義縣", "Puzi": "嘉義縣",
    # 臺南市
    "Tainan": "臺南市", "Tainan City": "臺南市", "Yongkang District": "臺南市",
    "Xinying District": "臺南市", "Yujing": "臺南市",
    # 高雄市
    "Kaohsiung City": "高雄市", "Fongshan District": "高雄市", "Sanmin (Zhengxing)": "高雄市",
    # 屏東縣
    "Pingtung City": "屏東縣", "Chaozhou": "屏東縣", "Donggang": "屏東縣", "Hengchun": "屏東縣",
    "Fangshan": "屏東縣",
    # 宜蘭縣、花蓮縣、臺東縣
    "Yilan": "宜蘭縣", "Luodong": "宜蘭縣",
    "Hualien City": "花蓮縣", "Xiulin": "花蓮縣", "Fengbin": "花蓮縣",
    "Taitung": "臺東縣", "Chishang": "臺東縣", "Guanshan": "臺東縣",
    # 離島
    "Magong": "澎湖縣",
    "Jincheng": "金門縣", "Jinhu": "金門縣", "Xikou Village": "金門縣", "Shangqi Village": "金門縣",
    "Baisha": "金門縣",  # 經緯度在金門（澎湖也有白沙鄉，但位置不同）
    "Jieshoucun": "連江縣",
}

# 電信業者中文名稱：ASN（自治系統編號）→ 名稱。
# 只放 DB-IP 資料裡英文名稱能確認身分的業者；其他業者直接顯示資料庫裡的英文名稱。
ISP_NAMES_ZH = {
    3462: "中華電信",                 # Chunghwa Telecom（HiNet 固網）
    17421: "中華電信（行動網路）",      # Mobile Business Group（中華電信行動通信分公司）
    24158: "台灣大哥大",              # Taiwan Mobile
    9924: "台灣固網",                 # Taiwan Fixed Network（台灣大哥大集團的固網）
    9674: "遠傳電信",                 # Far EastTone
    18412: "遠傳電信",                # Far EastTone
    4780: "數位聯合電信（Seednet）",   # Digital United
    9919: "新世紀資通",               # New Century InfoComm（遠傳集團的固網）
    17709: "亞太電信",                # Asia Pacific Telecom
    38841: "凱擘大寬頻",              # kbro
    131596: "台灣寬頻通訊（TBC）",     # TBC
    18182: "So-net 台灣",            # Sony Network Taiwan
    1659: "臺灣學術網路（TANet）",     # 學校的網路
    7539: "國家高速網路與計算中心",     # National Center for High-performance Computing
}

COUNTRY_NAMES_ZH = {"TW": "臺灣"}


@dataclass(frozen=True)
class IpInfo:
    """IP 查詢結果；查不到的欄位是 None。"""
    asn: int | None = None
    isp_name: str | None = None
    country_code: str | None = None
    country_name: str | None = None
    region: str | None = None  # 縣市（目前只有台灣有對照）


def describe(city_record: dict | None, asn_record: dict | None) -> IpInfo:
    """把 DB-IP 的原始查詢結果整理成 IpInfo（獨立出來方便單元測試）。"""
    asn = isp_name = country_code = country_name = region = None

    if asn_record:
        asn = asn_record.get("autonomous_system_number")
        isp_name = ISP_NAMES_ZH.get(asn) or asn_record.get("autonomous_system_organization")

    if city_record:
        country = city_record.get("country") or {}
        country_code = country.get("iso_code")
        country_name = COUNTRY_NAMES_ZH.get(country_code) or (country.get("names") or {}).get("en")
        city_en = ((city_record.get("city") or {}).get("names") or {}).get("en")
        if country_code == "TW":
            region = CITY_TO_COUNTY.get(city_en)

    return IpInfo(asn, isp_name, country_code, country_name, region)


class IpLookup:
    """開啟 DB-IP 的兩個資料庫檔案。檔案不存在時不會出錯，只是查不到資料。"""

    def __init__(self, ipdb_dir: Path):
        self.ipdb_dir = Path(ipdb_dir)
        self._city = self._open("dbip-city-lite.mmdb")
        self._asn = self._open("dbip-asn-lite.mmdb")
        version_file = self.ipdb_dir / "VERSION.txt"
        self.version = version_file.read_text(encoding="utf-8").strip() if version_file.exists() else None

    def _open(self, name: str):
        path = self.ipdb_dir / name
        return maxminddb.open_database(path) if path.exists() else None

    @property
    def loaded(self) -> bool:
        return self._city is not None and self._asn is not None

    def lookup(self, ip: str | None) -> IpInfo:
        if not ip:
            return IpInfo()
        try:
            city = self._city.get(ip) if self._city else None
            asn = self._asn.get(ip) if self._asn else None
        except ValueError:  # 不是合法的 IP 字串
            return IpInfo()
        return describe(city, asn)

    def close(self) -> None:
        for reader in (self._city, self._asn):
            if reader is not None:
                reader.close()
