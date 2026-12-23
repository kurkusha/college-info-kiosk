import configparser
import json
import pathlib
import re
import time

ROOT   = pathlib.Path(__file__).parent
STANDS = ROOT / "Разделы"
META   = STANDS / "_meta" / "stands.json"
OUT    = ROOT / "data" / "manifest.json"
CLICKS = ROOT / "data" / "clicks.json"

WINDOW_SECONDS = 7 * 86400
HOT_CLICKS_THRESHOLD = 10

ALLOWED = {
    ".pdf",
    ".jpg", ".jpeg", ".png", ".webp",
    ".url"
}

SCHEDULE_FOLDER_KEYS = {"schedule", "расписание", "raspisanie"}
ACHIEVEMENTS_FOLDER_KEYS = {"наши достижения", "достижения", "achievements"}

# Корни дней недели (1 = Пн .. 6 = Сб, совпадает с JS Date.getDay())
DAY_PATTERNS = [
    (1, r"(понедельн|\bпн\b|\bmon\b|\bmonday\b)"),
    (2, r"(вторник|\bвт\b|\btue\b|\btuesday\b)"),
    (3, r"(сред|\bср\b|\bwed\b|\bwednesday\b)"),
    (4, r"(четверг|\bчт\b|\bthu\b|\bthursday\b)"),
    (5, r"(пятниц|\bпт\b|\bfri\b|\bfriday\b)"),
    (6, r"(суббот|\bсб\b|\bsat\b|\bsaturday\b)"),
]

MAIN_SCHEDULE_PATTERN = r"(основн\w*|главн\w*|\bmain\b|\bbase\b)"
LEADING_ORDER_RE = re.compile(r"^\s*(\d+)\s*(?:[._\-–—!@]+|\s+)\s*(.+)$")


def parse_hot_and_order(raw_base: str) -> tuple[bool, int | None, str]:
    """
    Разбирает имя (без расширения) на:
    - есть ли метка горячего документа ('!')
    - числовой префикс порядка (если задан)
    - очищенный остаток названия без ведущих '!', '@', номера и разделителей

    Поддерживает варианты:
    '!1_программа', '1!_программа', '1_!программа', '1.!программа', '!1.программа',
    '@Новости', '3_@Мероприятия', '@3_Мероприятия'.
    """
    s = raw_base.strip()
    has_hot = "!" in s
    s_clean = re.sub(r"[!@]", " ", s).strip()
    s_clean = re.sub(r"\s{2,}", " ", s_clean)

    m = LEADING_ORDER_RE.match(s_clean)
    if m:
        order_num = int(m.group(1))
        rest = m.group(2).lstrip("!@._-–— ").strip()
        return has_hot, order_num, rest

    rest = s_clean.lstrip("!@._-–— ").strip()
    return has_hot, None, rest


def get_base_label(name: str, is_file: bool) -> str:
    """
    Возвращает имя без расширения (для файлов) или полное имя (для папок/подразделов),
    не путая '1.Заочное' с расширением файла.
    """
    if not is_file:
        return name
    if re.fullmatch(r"[!@0-9._\-–—\s]*\d+\.[^.]+", name):
        return name
    return pathlib.Path(name).stem


def nice_title(name: str, strip_leading_number: bool = False, is_file: bool = False) -> str:
    base = get_base_label(name, is_file=is_file)
    has_hot, _, cleaned = parse_hot_and_order(base)
    if strip_leading_number or has_hot or ("@" in base):
        base = cleaned
    else:
        base = base.lstrip("!")
    base = re.sub(r"[_\-]+", " ", base)
    return base.strip()


def entry_sort_key(raw_name: str, title: str = "", is_file: bool = False) -> tuple:
    """
    Сортировка по числу в начале имени (1_..., !1_..., 1!_..., 1.Название, 10_...):
    0 — элементы с числовым префиксом по числу по возрастанию
    1 — элементы без числа в начале по алфавиту
    """
    base = get_base_label(raw_name, is_file=is_file)
    _, num, cleaned_name = parse_hot_and_order(base)
    clean_title = title or cleaned_name or base
    if num is not None:
        return (0, num, clean_title.lower(), base.lower())
    return (1, 0, clean_title.lower(), base.lower())


def read_json(p, default):
    try:
        return json.loads(p.read_text("utf-8"))
    except Exception:
        return default


def load_clicks_7d(now_ts: float) -> dict[str, int]:
    """Возвращает словарь {ключ_файла: количество_кликов_за_7_дней}."""
    raw = read_json(CLICKS, {})
    if not isinstance(raw, dict):
        return {}

    cutoff = now_ts - WINDOW_SECONDS
    counts: dict[str, int] = {}

    for key, timestamps in raw.items():
        if not isinstance(key, str) or not isinstance(timestamps, list):
            continue
        recent_count = sum(
            1 for ts in timestamps
            if isinstance(ts, (int, float)) and ts >= cutoff
        )
        if recent_count > 0:
            counts[key] = recent_count

    return counts


def build_item_key(stand_id: str, file_name: str, subfolder_name: str | None = None) -> str:
    if subfolder_name:
        return f"{stand_id}/{subfolder_name}/{file_name}"
    return f"{stand_id}/{file_name}"


def parse_url_file(path: pathlib.Path) -> str | None:
    """Извлекает URL из Windows-ярлыка (.url), созданного через drag & drop."""
    cfg = configparser.ConfigParser(interpolation=None)
    for enc in ("utf-8-sig", "cp1251", "latin-1"):
        try:
            content = path.read_text(encoding=enc)
            cfg.read_string(content)
            if "InternetShortcut" in cfg and "URL" in cfg["InternetShortcut"]:
                return cfg["InternetShortcut"]["URL"].strip()
            m = re.search(r"^URL=(.+)$", content, flags=re.MULTILINE | re.IGNORECASE)
            if m:
                return m.group(1).strip()
        except Exception:
            continue
    return None


def detect_day_of_week(item: dict) -> int | None:
    """Возвращает 1..6 (Пн..Сб), если в названии файла указан день недели."""
    haystack = f"{item.get('title', '')} {item.get('name', '')}".lower()
    for day_num, pattern in DAY_PATTERNS:
        if re.search(pattern, haystack):
            return day_num
    return None


def is_main_schedule(item: dict) -> bool:
    haystack = f"{item.get('title', '')} {item.get('name', '')}".lower()
    return bool(re.search(MAIN_SCHEDULE_PATTERN, haystack))


def schedule_file_sort_key(item: dict, idx: int) -> tuple:
    """
    Порядок внутри расписания:
    0 — основное расписание
    1..6 — дни недели (Пн..Сб)
    2 — прочие файлы
    """
    if is_main_schedule(item):
        return (0, 0, idx)
    day_num = item.get("dayOfWeek")
    if day_num is not None:
        return (1, day_num, idx)
    return (2, 0, idx)


def is_schedule_stand(stand_id: str, stand_title: str) -> bool:
    _, _, cleaned_id = parse_hot_and_order(stand_id)
    id_candidates = {stand_id.strip().lower(), cleaned_id.strip().lower()}
    title_lower = stand_title.strip().lower()
    return (
        bool(id_candidates & SCHEDULE_FOLDER_KEYS)
        or any(k in title_lower for k in SCHEDULE_FOLDER_KEYS)
        or "расписан" in title_lower
    )


def is_achievements_stand(stand_id: str, stand_title: str) -> bool:
    _, _, cleaned_id = parse_hot_and_order(stand_id)
    norm_id = re.sub(r"[_\-]+", " ", cleaned_id).strip().lower()
    norm_title = stand_title.strip().lower()
    return (
        norm_id in ACHIEVEMENTS_FOLDER_KEYS
        or norm_title in ACHIEVEMENTS_FOLDER_KEYS
        or "достижен" in norm_id
        or "достижен" in norm_title
    )


def has_newest_first_flag(raw_name: str, title: str = "") -> bool:
    """
    Возвращает True, если папка/подраздел отмечен маркером '@' для сортировки
    по дате добавления (новые — первыми).
    """
    return ("@" in raw_name) or ("@" in title)


def collect_items_in_dir(
    directory: pathlib.Path,
    stand_id: str,
    hot_set: set,
    file_titles: dict,
    is_sched: bool,
    clicks_7d: dict[str, int],
    subfolder_name: str | None = None,
    sort_by_mtime_desc: bool = False,
) -> list:
    items = []
    for f in directory.iterdir():
        ext = f.suffix.lower()
        if not f.is_file() or ext not in ALLOWED:
            continue

        base_label = get_base_label(f.name, is_file=True)
        name_has_hot, _, _ = parse_hot_and_order(base_label)

        raw_custom_title = file_titles.get(f.name)
        custom_has_hot = isinstance(raw_custom_title, str) and ("!" in raw_custom_title)
        starts_with_hot = name_has_hot or custom_has_hot

        clean_title = (
            re.sub(r"[_\-]+", " ", raw_custom_title.replace("!", " ")).strip()
            if isinstance(raw_custom_title, str) and raw_custom_title.strip()
            else nice_title(f.name, strip_leading_number=True, is_file=True)
        )

        item_key = build_item_key(stand_id, f.name, subfolder_name)
        count_7d = clicks_7d.get(item_key, 0)
        hot_by_clicks = count_7d >= HOT_CLICKS_THRESHOLD

        try:
            st_info = f.stat()
            created_ts = getattr(st_info, "st_birthtime", None)
            if created_ts is None:
                created_ts = st_info.st_ctime
            added_ts = max(float(created_ts or 0.0), float(st_info.st_mtime or 0.0))
        except Exception:
            added_ts = 0.0

        item = {
            "name": f.name,
            "ext": ext,
            "title": clean_title,
            "clicks7d": count_7d,
            "hot": starts_with_hot or (f.name in hot_set) or hot_by_clicks,
            "_added_ts": added_ts,
        }
        if subfolder_name:
            item["subfolder"] = subfolder_name

        if ext == ".url":
            target_url = parse_url_file(f)
            if not target_url:
                continue
            item["url"] = target_url
            item["ext"] = "ССЫЛКА"

        if is_sched:
            day_num = detect_day_of_week(item)
            if day_num is not None:
                item["dayOfWeek"] = day_num

        items.append(item)

    if sort_by_mtime_desc:
        items.sort(
            key=lambda it: (
                -it.get("_added_ts", 0.0),
                it.get("title", "").lower(),
                it.get("name", "").lower(),
            )
        )
    else:
        items.sort(key=lambda it: entry_sort_key(it.get("name", ""), it.get("title", ""), is_file=True))

        if is_sched:
            items = [
                item for _, item in sorted(
                    enumerate(items),
                    key=lambda pair: schedule_file_sort_key(pair[1], pair[0])
                )
            ]

    for item in items:
        item.pop("_added_ts", None)

    return items


def main():
    now_ts = time.time()
    meta = read_json(META, {"order": [], "titles": {}})
    clicks_7d = load_clicks_7d(now_ts)
    stands = {}

    if not STANDS.exists():
        STANDS.mkdir(parents=True, exist_ok=True)

    for d in STANDS.iterdir():
        if not d.is_dir() or d.name.startswith("_"):
            continue

        local = read_json(d / "meta.json", {})
        hot_set = set(local.get("hot") or [])
        file_titles = local.get("fileTitles") or {}
        sub_titles = local.get("subfolderTitles") or {}
        stand_title = (
            local.get("title")
            or meta.get("titles", {}).get(d.name)
            or nice_title(d.name, strip_leading_number=True, is_file=False)
        )
        is_sched = is_schedule_stand(d.name, stand_title)
        is_achievements = is_achievements_stand(d.name, stand_title)
        meta_newest_first = bool(local.get("sortNewestFirst", False))
        sort_newest_stand = is_achievements or meta_newest_first or has_newest_first_flag(d.name, stand_title)

        files = collect_items_in_dir(
            d,
            d.name,
            hot_set,
            file_titles,
            is_sched,
            clicks_7d,
            sort_by_mtime_desc=sort_newest_stand,
        )

        subfolders = []
        sub_dirs = [
            sub for sub in d.iterdir()
            if sub.is_dir() and not sub.name.startswith("_")
        ]
        sub_dirs.sort(
            key=lambda sub: entry_sort_key(
                sub.name,
                sub_titles.get(sub.name) or nice_title(sub.name, strip_leading_number=True, is_file=False),
                is_file=False,
            )
        )

        for sub in sub_dirs:
            sub_title = sub_titles.get(sub.name) or nice_title(sub.name, strip_leading_number=True, is_file=False)
            sort_newest_sub = sort_newest_stand or has_newest_first_flag(sub.name, sub_title)
            sub_files = collect_items_in_dir(
                sub,
                d.name,
                hot_set,
                file_titles,
                is_sched,
                clicks_7d,
                subfolder_name=sub.name,
                sort_by_mtime_desc=sort_newest_sub,
            )
            subfolders.append({
                "name": sub.name,
                "title": sub_title,
                "files": sub_files,
            })

        stands[d.name] = {
            "title": stand_title,
            "isSchedule": is_sched,
            "files": files,
            "subfolders": subfolders,
        }

    # Порядок определяется числом в начале имени раздела (1_..., !1_..., 1.Название, 2_..., ...), затем прочие разделы
    ordered_keys = sorted(
        stands.keys(),
        key=lambda k: entry_sort_key(k, stands[k].get("title") or "", is_file=False)
    )
    ordered = {k: stands[k] for k in ordered_keys}

    OUT.parent.mkdir(exist_ok=True)
    OUT.write_text(json.dumps({
        "order": list(ordered.keys()),
        "titles": {k: v["title"] for k, v in ordered.items()},
        "stands": ordered,
    }, ensure_ascii=False, indent=2), "utf-8")
    print("OK:", OUT)


if __name__ == "__main__":
    main()