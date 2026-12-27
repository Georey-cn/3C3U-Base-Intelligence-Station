# -*- coding: utf-8 -*-
"""
3C3U 基地情报站 · 构建脚本
一条命令生成全部产物：  python build.py

读取  src/3c3u.js  （唯一真身，日常只改这个文件）
输出  dist/3c3u.user.js        油猴版（src + UserScript 头）
      dist/loader.txt          ~300 字书签（CDN 取件，同一个脚本文件）
      dist/install.html        安装页（拖拽即装）
"""

import os
import re
import sys

# ============================ 改这里 ============================
VERSION = "0.8.22"

# ★ 发到 GitHub 前必改：<用户名>/<仓库名>
#   例：  SLUG = "georey/Minecraft3c3u-intel"
SLUG = "georey-cn/3C3U-Base-Intelligence-Station"

# CDN 优先顺序（主域 cdn.jsdelivr.net 实测取不到内容，故不放第一位）
CDN_HOSTS = [
    "https://fastly.jsdelivr.net/gh/{slug}@latest/dist/3c3u.user.js",
    "https://gcore.jsdelivr.net/gh/{slug}@latest/dist/3c3u.user.js",
]
# 书签实际取件的地址，按顺序试，取回版本号最大的那个。
# Pages / raw 直连仓库，push 完一两分钟就是新代码；jsDelivr 的 tag 与 latest
# 指针有很长缓存（实测新 tag 要几小时才认），所以只当兜底。
LOADER_SOURCES = [
    "https://{user}.github.io/{repo}/dist/3c3u.user.js",
    "https://fastly.jsdelivr.net/gh/{slug}@latest/dist/3c3u.user.js",
    "https://gcore.jsdelivr.net/gh/{slug}@latest/dist/3c3u.user.js",
    "https://raw.githubusercontent.com/{slug}/main/dist/3c3u.user.js",
]
# ===============================================================

ROOT = os.path.dirname(os.path.abspath(__file__))
SRC = os.path.join(ROOT, "src", "3c3u.js")
DIST = os.path.join(ROOT, "dist")


def read(p):
    with open(p, "r", encoding="utf-8") as f:
        return f.read()


def write(p, s):
    os.makedirs(os.path.dirname(p), exist_ok=True)
    with open(p, "w", encoding="utf-8", newline="\n") as f:
        f.write(s)
    return len(s.encode("utf-8"))


def header():
    return f"""// ==UserScript==
// @name         3C3U基地情报站
// @name:en      3C3U Base Intelligence Station
// @namespace    io.github.{SLUG.split('/')[0]}.3c3u
// @version      {VERSION}
// @description  任何网页都能挂上右下角深色面板：3c3u.info 服务器聊天实时筛坐标/基地/物资；在 3C3U 频道页时再加上频道新帖那一路。要存档可导出 PDF / ZIP / 文件夹 / Word / TXT
// @description:en Panel on any page: live-screens the 3C3U server chat for coordinates/intel, plus the QQ channel feed when you're on the channel page. Export PDF / ZIP / folder / Word / TXT.
// @author       {SLUG.split('/')[0]}
// @match        *://*/*
// @exclude      *://accounts.google.com/*
// @exclude      *://login.microsoftonline.com/*
// @updateURL    https://{SLUG.split('/')[0]}.github.io/{SLUG.split('/')[1]}/dist/3c3u.user.js
// @downloadURL  https://{SLUG.split('/')[0]}.github.io/{SLUG.split('/')[1]}/dist/3c3u.user.js
// @grant        GM_xmlhttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
// @connect      qq.com
// @connect      qpic.cn
// @connect      gtimg.com
// @connect      myqcloud.com
// @connect      *
// @run-at       document-start
// @noframes
// ==/UserScript==
"""


def build_userscript(src):
    body = header() + "\n" + src
    return body


# 品牌词黑名单：产物里出现就报错。避免把第三方 AI 品牌写进代码惹麻烦
BANNED = ["豆包", "DeepSeek", "deepseek", "ChatGPT", "文心一言", "通义千问", "Kimi", "Claude"]


def check(src):
    bad = [w for w in BANNED if w in src]
    if bad:
        print("[!] src/3c3u.js 里出现了品牌词：" + "、".join(bad) + "（换成「AI 助手」这类通用说法）")
    m = re.search(r"home:\s*'(https://pd\.qq\.com/g/[^/']+)'", src)
    if not m:
        print("[!] 找不到 CFG.home，单帖链接会拼错")
    elif ("const CHAN_URL = '" + m.group(1) + "'") not in src:
        print("[!] CFG.home 和 CHAN_URL 不一致，非频道页的提示会指向错的地址")
    if re.search(r"const VER = '", src) is None:
        print("[!] src 里没有 const VER，面板版本号会空")
    return not bad


def build_loader():
    """书签：谁先回话就先比版本，线上比缓存新就直接跑线上，否则跑缓存。
    这样子「点一次书签仍跑旧版」不会再出现，日常也不用等满 6 秒。"""
    user, repo = SLUG.split("/")
    urls = ",".join(
        "'" + u.format(user=user, repo=repo, slug=SLUG) + "'" for u in LOADER_SOURCES
    )
    js = r"""
(function(){
  if(document.getElementById('i3c-host')){alert('面板已经在页面上了；如果没看到，请刷新页面后再点一次。');return}
  var K='i3c_src_v2',U=[__URLS__],c=localStorage.getItem(K);
  function ver(t){var m=/@version\s+([0-9.]+)/.exec(t);return m?m[1]:'0'}
  function gt(p,q){p=p.split('.');q=q.split('.');for(var j=0;j<3;j++){var x=+p[j]||0,y=+q[j]||0;if(x!==y)return x>y}return false}
  var ran=false,done=false,b='',bv='0',gr=0;
  function go(t){if(ran)return;ran=true;
    try{(0,eval)(t)}catch(e){alert('3C3U 脚本执行失败：'+(e&&e.message||e))}}
  function decide(){if(done)return;done=true;if(gr){clearTimeout(gr);gr=0}
    if(!b){if(c)go(c);else{alert('脚本加载失败，请检查网络后重试。')}return}
    if(!c||gt(bv,ver(c)))go(b);else go(c)}
  function got(t){if(!t)return;var v=ver(t);
    if(!b||gt(v,bv)){b=t;bv=v;localStorage.setItem(K,t)}
    if(!gr)gr=setTimeout(decide,1200)}
  function get(u){return new Promise(function(res){
    var a=new AbortController(),t=setTimeout(function(){a.abort();res('')},6000);
    fetch(u,{cache:'no-store',signal:a.signal})
      .then(function(r){clearTimeout(t);return r.ok?r.text():''})
      .then(function(x){clearTimeout(t);res(x||'')})
      .catch(function(){clearTimeout(t);res('')})})}
  var fin=0;
  U.forEach(function(u){get(u).then(function(t){got(t);if(++fin>=U.length)decide()})});
})()
"""
    js = " ".join(js.split())  # 压成一行，书签里不能有换行
    js = js.replace("__URLS__", urls)
    return "javascript:" + js


def build_install(loader, sizes):
    tpl = read(os.path.join(ROOT, "templates", "install.html"))
    first_url = CDN_HOSTS[0].format(slug=SLUG)
    for k, v in {
        "{{LOADER}}": loader.replace("&", "&amp;").replace('"', "&quot;"),
        "{{LOADER_TEXT}}": loader.replace("&", "&amp;").replace("<", "&lt;"),
        "{{VER}}": VERSION,
        "{{SLUG}}": SLUG,
        "{{CDN}}": first_url,
        "{{SIZE_US}}": sizes["us"],
        "{{SIZE_LOADER}}": sizes["loader"],
        "{{LEN_LOADER}}": sizes["len_loader"],
    }.items():
        tpl = tpl.replace(k, v)
    return tpl


def kb(n):
    return "%.1f KB" % (n / 1024.0)


def main():
    src = read(SRC)
    ok = check(src)
    # 版本号单一来源：build.py 的 VERSION 覆盖 src 里的 VER，两边不会写岔
    src = re.sub(r"const VER = '[^']*';", "const VER = '%s';" % VERSION, src)
    # 「检查更新」拉取的地址与书签同源（raw 在页面里会被 CORS 挡，不放进这一组）
    user, repo = SLUG.split("/")
    upd = ",".join("'" + u.format(user=user, repo=repo, slug=SLUG) + "'" for u in LOADER_SOURCES[:3])
    src = src.replace("__UPD_URLS__", upd)
    us = build_userscript(src)
    loader = build_loader()

    sizes = {
        "us": kb(len(us.encode("utf-8"))),
        "loader": kb(len(loader.encode("utf-8"))),
        "len_loader": str(len(loader)),
    }

    write(os.path.join(DIST, "3c3u.user.js"), us)
    write(os.path.join(DIST, "loader.txt"), loader)
    write(os.path.join(DIST, "install.html"), build_install(loader, sizes))

    print("版本      ", VERSION)
    print("仓库      ", SLUG)
    print("油猴版    dist/3c3u.user.js  ", sizes["us"])
    print("300字书签 dist/loader.txt    ", sizes["len_loader"], "字符 /", sizes["loader"])
    print("安装页    dist/install.html")
    if SLUG == "USER/REPO":
        print("\n[!] SLUG 还是占位符，书签会加载不到脚本。改 build.py 顶部的 SLUG 后重跑。")
        return 1
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
