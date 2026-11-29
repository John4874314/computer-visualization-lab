# -*- coding: utf-8 -*-
"""
计算机可视化实验室 —— 截图图鉴素材生成器

职责：
  1. 扫描七个项目 04-构建产物 下的验收截图
  2. 统一裁切成 16:10 缩略图（两档尺寸）
  3. 从项目源码里提取算例中文名，给每张图配上标题与所属模块
  4. 产出 manifest.json，供 截图图鉴.html 与 总入口.html 读取

不需要任何第三方依赖之外的网络访问，只用 Pillow。
运行：python 05-图鉴素材/生成缩略图.py
"""
import json
import os
import re
import sys

try:
    from PIL import Image
except ImportError:
    sys.exit("需要 Pillow：pip install Pillow")

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT_DIR = os.path.join(ROOT, "05-图鉴素材")

# 单档缩略图：760×475 在 320–380px 的卡片宽度下足够覆盖 2 倍屏，
# 再大就是白白占空间（原图按需在灯箱里加载）
SIZES = {"t": (760, 475)}

# 八个项目：目录名 -> (编号, 简称, 主色, 副色)
PROJECTS = [
    ("01-算法与数据结构可视化", "01", "算法与数据结构", "#4f6ef7", "#06b6d4"),
    ("02-操作系统核心机制模拟", "02", "操作系统", "#10b981", "#84cc16"),
    ("03-计算机网络协议可视化", "03", "计算机网络", "#8b5cf6", "#6366f1"),
    ("04-计算机组成原理可视化", "04", "计算机组成原理", "#f59e0b", "#e11d48"),
    ("05-数据库系统原理可视化", "05", "数据库系统原理", "#0891b2", "#22d3ee"),
    ("06-编译原理可视化", "06", "编译原理", "#7c3aed", "#ec4899"),
    ("07-机器学习可视化", "07", "机器学习", "#dc2626", "#f97316"),
    ("08-计算机图形学可视化", "08", "计算机图形学", "#3b56d4", "#8b5cf6"),
    ("09-密码学与编码可视化", "09", "密码学与编码", "#d97706", "#c026d3"),
    ("10-体系结构与汇编可视化", "10", "体系结构与汇编", "#0f766e", "#0284c7"),
    ("11-内存布局可视化", "11", "内存布局", "#7c3aed", "#b45309"),
    ("12-数字电路可视化", "12", "数字电路", "#1d4ed8", "#15803d"),
    ("13-分布式系统可视化", "13", "分布式系统", "#c2410c", "#0f766e"),
    ("14-可观测性可视化", "14", "可观测性", "#0e7490", "#4338ca"),
    ("15-存储引擎可视化", "15", "存储引擎", "#7c2d12", "#334155"),
    ("16-缓存层级与性能", "16", "缓存层级", "#0369a1", "#a16207"),
    ("17-编译器后端与优化", "17", "编译器后端", "#6d28d9", "#0f766e"),
    ("18-纹理与采样", "18", "纹理采样", "#be185d", "#b45309"),
]

# 项目八：截图名里直接带模块名，一一对应即可
EIGHT_MODULES = {
    "光栅化填满": "光栅化",
    "光栅化锯齿细长三角形": "光栅化",
    "抗锯齿16倍采样": "光栅化",
    "抗锯齿关闭左上规则": "光栅化",
    "贝塞尔三次S形": "贝塞尔曲线",
    "贝塞尔自交成环": "贝塞尔曲线",
    "贝塞尔四次三波峰": "贝塞尔曲线",
    "贝塞尔扁平化粗容差": "贝塞尔曲线",
    "光照模型Phong": "光照模型",
    "光照Blinn低指数": "光照模型",
    "光照只留高光": "光照模型",
    "光照琥珀材质": "光照模型",
    "深度缓冲对照": "深度缓冲",
    "深度缓冲先近后远": "深度缓冲",
    "深度伪彩色": "深度缓冲",
}

# 项目九：截图名里直接带模块名
NINE_MODULES = {
    "哈希摘要": "哈希",
    "哈希雪崩效应": "哈希",
    "哈希雪崩分布": "哈希",
    "CRC32雪崩很弱": "哈希",
    "哈希中文输入": "哈希",
    "凯撒密码频率泄漏": "对称加密",
    "维吉尼亚频率压平": "对称加密",
    "AES状态矩阵首帧": "对称加密",
    "AES第八轮MixColumns": "对称加密",
    "RSA加密链路": "公钥密码",
    "RSA快速幂逐步": "公钥密码",
    "DH离散对数成本": "公钥密码",
    "Base64编码": "编码",
    "UTF8字节对照": "编码",
    "URL编码中文": "编码",
    "Huffman树": "编码",
    "Huffman频率不均": "编码",
}

# 项目十：截图名里直接带模块名
TEN_MODULES = {
    "R型指令编码": "指令编码",
    "I型addi编码": "指令编码",
    "I型lw编码": "指令编码",
    "I型beq编码": "指令编码",
    "J型jal编码": "指令编码",
    "栈帧调用开始": "栈帧",
    "栈帧分配局部": "栈帧",
    "栈帧已恢复": "栈帧",
    "分支预测循环": "分支预测",
    "分支预测严交替": "分支预测",
    "分支预测深流水线": "分支预测",
    "乱序执行时序": "乱序执行",
    "数据冒险重排序": "乱序执行",
    "数据冒险不转发": "乱序执行",
    "程序数组求和": "程序运行",
    "程序找最大值": "程序运行",
    "递归阶乘栈帧": "程序运行",
}

# 项目十一：截图名里直接带模块名
ELEVEN_MODULES = {
    "糟糕排列12字节": "结构体对齐",
    "重排后8字节": "结构体对齐",
    "混合类型24字节": "结构体对齐",
    "链表节点16字节": "结构体对齐",
    "pack1零填充": "结构体对齐",
    "pack2折中": "结构体对齐",
    "堆首次适配": "堆分配",
    "堆最佳适配": "堆分配",
    "堆最坏适配": "堆分配",
    "堆小尺寸400": "堆分配",
    "地址空间初始": "地址空间",
    "地址空间堆涨到400M": "地址空间",
    "地址空间碰撞": "地址空间",
    "地址空间栈栈对照": "地址空间",
    "说明页分工": "说明",
}

# 项目十二：截图名里直接带模块名
TWELVE_MODULES = {
    "三人表决器卡诺图": "布尔化简",
    "奇校验化简不了": "布尔化简",
    "七段a段带无关项": "布尔化简",
    "无关项化简": "布尔化简",
    "两变量a或b": "布尔化简",
    "与门真值表": "逻辑门",
    "异或门三输入": "逻辑门",
    "与非门四输入": "逻辑门",
    "半加器": "组合电路",
    "全加器111": "组合电路",
    "译码器遍历": "组合电路",
    "多路选择器": "组合电路",
    "D触发器波形": "时序电路",
    "D触发器长序列": "时序电路",
    "模8计数器": "时序电路",
}

# 项目十三：截图名里直接带模块名
THIRTEEN_MODULES = {
    "集群初始状态": "选主与复制",
    "选主进行中": "选主与复制",
    "选出Leader": "选主与复制",
    "写入未提交": "选主与复制",
    "复制并提交": "选主与复制",
    "三节点集群": "选主与复制",
    "分区32多数派侧": "分区与CAP",
    "分区221全瘫": "分区与CAP",
    "分区31": "分区与CAP",
    "四模型说明": "一致性模型",
    "读到最新值": "一致性模型",
    "读到过期值": "一致性模型",
    "读到幽灵值": "一致性模型",
    "因果违反": "一致性模型",
    "说明页边界": "说明",
}

# 项目十四：截图名里直接带模块名
FOURTEEN_MODULES = {
    "日志流与级别分布": "日志",
    "指纹聚合": "日志",
    "采样策略对比": "日志",
    "头部采样20%": "日志",
    "分位数平均值骗人": "指标",
    "直方图桶": "指标",
    "桶估算误差": "指标",
    "Counter重置": "指标",
    "Counter无重置": "指标",
    "告警抑制尖峰": "指标",
    "告警for调小": "指标",
    "链路瀑布图": "链路追踪",
    "关键路径": "链路追踪",
    "self time归因": "链路追踪",
    "N+1查询": "链路追踪",
    "说明页三支柱": "说明",
}

# 项目十五：截图名里直接带模块名
FIFTEEN_MODULES = {
    "B树初始空树": "B+树",
    "B树插4个key": "B+树",
    "B树首次分裂": "B+树",
    "B树长到3层": "B+树",
    "B树查找路径": "B+树",
    "B树查不到": "B+树",
    "LSM初始": "LSM树",
    "LSM连写12条": "LSM树",
    "LSM读放大": "LSM树",
    "LSM放大系数": "LSM树",
    "缓冲池初始": "缓冲池",
    "预热热数据": "缓冲池",
    "全表扫描后": "缓冲池",
    "两种策略对比": "缓冲池",
    "放大权衡表": "缓冲池",
    "说明页": "说明",
}

# 项目十八：截图名里带模块名
EIGHTEEN_MODULES = {
    "低频纹理放大": "过滤与放大",
    "高频纹理放大": "过滤与放大",
    "局部放大对比": "过滤与放大",
    "采样成本": "过滤与放大",
    "缩小时混叠": "过滤与放大",
    "误差对比表": "过滤与放大",
    "整比巧合": "过滤与放大",
    "mip链9层": "Mipmap",
    "mip内存开销": "Mipmap",
    "LOD计算": "Mipmap",
    "不用mip与用mip": "Mipmap",
    "强制LOD过清晰": "Mipmap",
    "强制LOD太模糊": "Mipmap",
    "平面映射": "UV映射",
    "WRAP三种模式": "UV映射",
    "球面极点挤压": "UV映射",
    "说明页": "说明",
}

# 项目十六：截图名里直接带模块名
SIXTEEN_MODULES = {
    "五级层级阶梯": "缓存层级",
    "地址拆解5192": "缓存层级",
    "组与槽16组1路": "缓存层级",
    "顺序访问32次": "缓存层级",
    "单次未命中": "缓存层级",
    "32矩阵装得下": "遍历顺序",
    "64矩阵差12倍": "遍历顺序",
    "128矩阵": "遍历顺序",
    "行遍历热力图": "遍历顺序",
    "冲突4指针1路": "冲突与伪共享",
    "冲突6指针": "冲突与伪共享",
    "伪共享2线程": "冲突与伪共享",
    "伪共享4线程": "冲突与伪共享",
    "伪共享传输轨迹": "冲突与伪共享",
    "说明页层级": "说明",
}

# 项目十七：截图名里直接带模块名
SEVENTEEN_MODULES = {
    "菱形CFG与phi": "SSA与支配",
    "支配关系表": "SSA与支配",
    "支配边界矩阵": "SSA与支配",
    "循环CFG回边": "SSA与支配",
    "循环的支配边界": "SSA与支配",
    "变量定义点": "SSA与支配",
    "链式12周期": "指令调度",
    "宽度1": "指令调度",
    "宽度6": "指令调度",
    "依赖边表": "指令调度",
    "常量折叠": "优化遍",
    "死代码消除": "优化遍",
    "循环不变量外提": "优化遍",
    "说明页": "说明",
}

# 项目十八：截图名里带模块名
EIGHTEEN_MODULES = {
    "低频纹理放大": "过滤与放大",
    "高频纹理放大": "过滤与放大",
    "局部放大对比": "过滤与放大",
    "采样成本": "过滤与放大",
    "缩小时混叠": "过滤与放大",
    "误差对比表": "过滤与放大",
    "整比巧合": "过滤与放大",
    "mip链9层": "Mipmap",
    "mip内存开销": "Mipmap",
    "LOD计算": "Mipmap",
    "不用mip与用mip": "Mipmap",
    "强制LOD过清晰": "Mipmap",
    "强制LOD太模糊": "Mipmap",
    "平面映射": "UV映射",
    "WRAP三种模式": "UV映射",
    "球面极点挤压": "UV映射",
    "说明页": "说明",
}

# 项目七：截图 slug -> 源码里的算例中文名（取自各引擎 PRESETS 的 name 字段）
SEVEN_ENGINES = {
    "classic": "经典算法",
    "conv": "卷积与池化",
    "grad": "梯度下降与优化",
    "nn": "神经网络与反向传播",
}
SEVEN_NAMES = {
    # classic.js
    "kmBlobs": "三团高斯点（K=3）",
    "kmStretch": "长条三簇 · 落进较差的解",
    "kmStretchGood": "长条三簇 · 更好的解",
    "kmMoons": "两个月牙（K=2）",
    "treeWeather": "天气决策（信息熵 · ID3）",
    "treeWeatherGini": "天气决策（基尼指数 · CART）",
    "treeWeather1": "天气决策（限制深度为 1）",
    "treeMushroom": "蘑菇可食性（含一个纯噪声特征）",
    "knnNoise1": "月牙 + 3 个错标点（K=1）",
    "knnNoise5": "同一批点（K=5）",
    "knnCircles3": "同心圆（K=3）",
    "knnXor1": "四角异类（K=1）",
    "lrLinear": "线性可分（η=0.5）",
    "lrSlow": "线性可分（η=0.05）",
    "lrXor": "四角异类（η=0.5，学习率偏大）",
    "lrXorSmall": "四角异类（η=0.2，不跳了）",
    "lrCircles": "同心圆（直线的极限）",
    "lrMoons": "两个月牙（互相咬合）",
    # conv.js
    "blur3": "均值模糊 · 卷积的最小例子",
    "edge": "拉普拉斯 · 只留下「变化」",
    "sobelX": "Sobel 横轴 · 有方向地看",
    "sharpen": "锐化 · 把边缘再放大一点",
    "stride2": "步长 2 · 一边卷一边缩小",
    "padSame": "填充 1 · 让输出保持原尺寸",
    "dilate": "空洞卷积 · 不缩小也能看更大",
    "poolMax": "最大池化 · 只留最强的那一个",
    "poolAvg": "平均池化 · 留下整体的强度",
    "twoch": "双通道拉普拉斯",
    "multik": "两个核 · 输出两张特征图",
    # grad.js
    "bowl": "二次碗 · 标准下降",
    "slow": "学习率太小 · 挪不动",
    "fast": "学习率太大 · 一个方向炸了",
    "ravine": "病态二次型 · 锯齿",
    "rosen": "香蕉函数 · 翻过山脊",
    "rosenStuck": "香蕉函数 · 学习率不够，卡住",
    "saddle": "鞍点 · 一阶方法的两难",
    "illMom": "病态二次型 · 动量法",
    "illAdam": "病态二次型 · Adam",
    "multi": "多峰 · 掉进最近的那口井",
    "multiB": "多峰 · 换个起点换个结果",
    # nn.js
    "neuron": "一个神经元 · 全部手算",
    "two": "两层网络 · 链式法则登场",
    "xor": "XOR · 必须要有隐藏层",
    "relu": "ReLU · 为什么深网络离不开它",
    "softmax": "多分类 · Softmax + 交叉熵",
    "regress": "回归任务 · 输出层为什么用线性",
    "deep": "四层网络 · 梯度还传得回去吗",
}

# 项目六：文件名前缀 -> 所属模块
SIX_MODULES = {
    "01": "词法分析",
    "02": "语法分析",
    "03": "中间代码与优化",
    "04": "运行时与代码生成",
    "05": "说明",
}

# 项目一到四：文件名里没有模块信息，按关键词归属到模块
# 顺序有意义：先匹配到的先赢
MODULE_RULES = {
    "01": [
        ("拓扑", "图算法"),          # 必须排在「排序」之前
        ("Kruskal", "图算法"), ("Dijkstra", "图算法"),
        ("排序", "排序算法"),
        ("迷宫", "迷宫生成"), ("寻路", "迷宫与寻路"), ("A*", "迷宫与寻路"),
        ("说明", "说明"),
    ],
    "02": [
        ("调度", "CPU 调度"), ("时间片", "CPU 调度"),
        ("动态分区", "内存管理"), ("紧凑", "内存管理"),
        ("页面置换", "页面置换"),
        ("银行家", "死锁"), ("资源分配图", "死锁"),
        ("说明", "说明"),
    ],
    "03": [
        ("GBN", "可靠传输"), ("SR", "可靠传输"), ("停等", "可靠传输"),
        ("握手", "TCP 连接管理"), ("TIME", "TCP 连接管理"), ("ACK", "TCP 连接管理"),
        ("完整过程", "TCP 连接管理"),
        ("慢启动", "拥塞控制"), ("拥塞", "拥塞控制"), ("快恢复", "拥塞控制"),
        ("CD", "CSMA/CD 与退避"),
        ("说明", "说明"),
    ],
    "04": [
        ("ALU", "指令流水线"), ("load-use", "指令流水线"), ("分支", "指令流水线"),
        ("混合场景", "指令流水线"),
        ("映射", "Cache 存储器"), ("相联", "Cache 存储器"),
        ("容量缺失", "Cache 存储器"), ("FIFO", "Cache 存储器"),
        ("四码", "数据表示"), ("定点", "数据表示"), ("浮点", "数据表示"),
        ("乘法", "定点乘除法"), ("除法", "定点乘除法"),
        ("说明", "说明"),
    ],
}

# 模块展示名修正：关键词里没有的完整叫法
MODULE_RENAME = {
    "TCP": "TCP 连接管理",
    "CSMA": "CSMA/CD 与退避",
    "流水线": "指令流水线",
    "Cache": "Cache 存储器",
    "定点乘除": "定点乘除法",
}

# 标题里的英文缩写修正（只做确定无歧义的）
TITLE_FIX = [
    ("TIME WAIT", "TIME_WAIT"),
    ("A星", "A*"),
    ("CD", "CSMA/CD"),
    ("SR只", "SR 只"),
]

_CJK = r"\u4e00-\u9fff"


def space_cjk(s):
    """中英文/数字之间补空格，纯排版用途。"""
    s = re.sub(r"([%s])([A-Za-z0-9])" % _CJK, r"\1 \2", s)
    s = re.sub(r"([A-Za-z0-9])([%s])" % _CJK, r"\1 \2", s)
    return re.sub(r"\s+", " ", s).strip()


def module_for(project_idx, title):
    for kw, mod in MODULE_RULES.get(project_idx, []):
        if kw in title:
            return mod
    return ""


def is_probe(name):
    """验证截图与入口页截图不属于展示素材。"""
    return ("视觉探针" in name) or name.startswith("总入口页") or ("探针" in name)


def title_for(project_idx, fname):
    """
    返回 (module, title)。module 用于分组，title 是人读的图注。
    """
    stem = os.path.splitext(fname)[0]

    if project_idx == "07":
        # 07-classic-01-kmBlobs  -> engine=classic, slug=kmBlobs
        m = re.match(r"^07-(classic|conv|grad|nn)-(\d+)-(.+)$", stem)
        if m:
            engine, num, slug = m.group(1), m.group(2), m.group(3)
            return (SEVEN_ENGINES.get(engine, engine),
                    "%s · %s" % (num.zfill(2), SEVEN_NAMES.get(slug, slug)))

    if project_idx == "08":
        # 截图-1-光栅化填满 -> num=1, rest=光栅化填满
        m = re.match(r"^截图[-_]?0*(\d+)[-_]?(.*)$", stem)
        if m:
            num, rest = m.group(1), m.group(2)
            module = EIGHT_MODULES.get(rest, "")
            return (module, "%s · %s" % (num.zfill(2), rest))

    if project_idx == "09":
        m = re.match(r"^截图[-_]?0*(\d+)[-_]?(.*)$", stem)
        if m:
            num, rest = m.group(1), m.group(2)
            module = NINE_MODULES.get(rest, "")
            return (module, "%s · %s" % (num.zfill(2), rest))

    if project_idx == "10":
        m = re.match(r"^截图[-_]?0*(\d+)[-_]?(.*)$", stem)
        if m:
            num, rest = m.group(1), m.group(2)
            module = TEN_MODULES.get(rest, "")
            return (module, "%s · %s" % (num.zfill(2), rest))
    if project_idx == "11":
        m = re.match(r"^截图[-_]?0*(\d+)[-_]?(.*)$", stem)
        if m:
            num, rest = m.group(1), m.group(2)
            module = ELEVEN_MODULES.get(rest, "")
            return (module, "%s · %s" % (num.zfill(2), rest))

    if project_idx == "12":
        m = re.match(r"^截图[-_]?0*(\d+)[-_]?(.*)$", stem)
        if m:
            num, rest = m.group(1), m.group(2)
            module = TWELVE_MODULES.get(rest, "")
            return (module, "%s · %s" % (num.zfill(2), rest))

    if project_idx == "13":
        m = re.match(r"^截图[-_]?0*(\d+)[-_]?(.*)$", stem)
        if m:
            num, rest = m.group(1), m.group(2)
            module = THIRTEEN_MODULES.get(rest, "")
            return (module, "%s · %s" % (num.zfill(2), rest))

    if project_idx == "14":
        m = re.match(r"^截图[-_]?0*(\d+)[-_]?(.*)$", stem)
        if m:
            num, rest = m.group(1), m.group(2)
            module = FOURTEEN_MODULES.get(rest, "")
            return (module, "%s · %s" % (num.zfill(2), rest))

    if project_idx == "15":
        m = re.match(r"^截图[-_]?0*(\d+)[-_]?(.*)$", stem)
        if m:
            num, rest = m.group(1), m.group(2)
            module = FIFTEEN_MODULES.get(rest, "")
            return (module, "%s · %s" % (num.zfill(2), rest))

    if project_idx == "16":
        m = re.match(r"^截图[-_]?0*(\d+)[-_]?(.*)$", stem)
        if m:
            num, rest = m.group(1), m.group(2)
            module = SIXTEEN_MODULES.get(rest, "")
            return (module, "%s · %s" % (num.zfill(2), rest))

    if project_idx == "17":
        m = re.match(r"^截图[-_]?0*(\d+)[-_]?(.*)$", stem)
        if m:
            num, rest = m.group(1), m.group(2)
            module = SEVENTEEN_MODULES.get(rest, "")
            return (module, "%s · %s" % (num.zfill(2), rest))

    if project_idx == "18":
        m = re.match(r"^截图[-_]?0*(\d+)[-_]?(.*)$", stem)
        if m:
            num, rest = m.group(1), m.group(2)
            module = EIGHTEEN_MODULES.get(rest, "")
            return (module, "%s · %s" % (num.zfill(2), rest))

    if project_idx == "06":
        # 04-cg-01-待处理的中间代码 / 01-词法分析
        m = re.match(r"^(\d+)-(?:cg-)?(\d*)-?(.*)$", stem)
        if m:
            head, sub, rest = m.group(1), m.group(2), m.group(3)
            module = SIX_MODULES.get(head, head)
            if sub:
                return (module, "%s · %s" % (sub, rest.replace("_", " ").strip()))
            return (module, rest.replace("_", " ").strip())

    # 项目管理一至五：截图-1-排序运行中 / 截图-01-B树-三层树的静态结构
    m = re.match(r"^截图[-_]?0*(\d+)[-_]?(.*)$", stem)
    if m:
        num, rest = m.group(1), m.group(2)
        if "-" in rest:
            module, _, tail = rest.partition("-")
            body = "%s · %s" % (num.zfill(2), tail.replace("_", " "))
            return (module, body)
        return ("", "%s · %s" % (num.zfill(2), rest.replace("_", " ")))

    return ("", stem.replace("_", " "))


def make_thumb(src, dst, size):
    """居中偏上裁切成目标比例，再缩放。截图的信息重心在上半部。"""
    tw, th = size
    target_ratio = tw / float(th)
    im = Image.open(src).convert("RGB")
    w, h = im.size

    if w / float(h) > target_ratio:
        # 太宽：横向居中裁
        new_w = int(round(h * target_ratio))
        left = (w - new_w) // 2
        im = im.crop((left, 0, left + new_w, h))
    else:
        # 太高：从顶部往下裁，保留标题栏与主画布
        new_h = int(round(w / target_ratio))
        im = im.crop((0, 0, w, min(new_h, h)))

    im = im.resize((tw, th), Image.LANCZOS)
    im.save(dst, "JPEG", quality=86, optimize=True, progressive=True)


def main():
    entries = []
    used = 0

    for dirname, idx, short, c1, c2 in PROJECTS:
        prod = os.path.join(ROOT, dirname, "04-构建产物")
        if not os.path.isdir(prod):
            print("跳过（无构建产物）: %s" % dirname)
            continue

        files = []
        for base, _dirs, names in os.walk(prod):
            for n in names:
                if not n.lower().endswith(".png"):
                    continue
                if is_probe(n):
                    continue
                files.append(os.path.join(base, n))

        # 按文件名里的数字排序，保证 1,2,3... 而不是 1,10,2
        def sort_key(p):
            s = os.path.basename(p)
            nums = re.findall(r"\d+", s)
            return (int(nums[0]) if nums else 0, s)
        files.sort(key=sort_key)

        for src in files:
            fname = os.path.basename(src)
            module, title = title_for(idx, fname)

            # 补模块归属（项目一到四文件名里没有模块信息）
            if not module:
                module = module_for(idx, title)

            # 标题排版：修正缩写 + 中英文加空格
            for a, b in TITLE_FIX:
                title = title.replace(a, b)
            if "·" in title:
                head, _, tail = title.partition("·")
                title = head.strip() + " · " + space_cjk(tail.strip())
            else:
                title = space_cjk(title)
            module = space_cjk(module)
            module = MODULE_RENAME.get(module, module)

            # 项目六的整页总览图（01-词法分析.png）没有序号，
            # 标题会和模块名重复，改成更清楚的图注
            if idx == "06" and module and "·" not in title:
                title = module + " · 整页总览"
            elif module and title == module:
                title = module + " · 整页总览"

            rel = os.path.relpath(src, ROOT).replace("\\", "/")
            # 缩略图文件名：项目号-序号-原文件名（去掉扩展名）
            safe = re.sub(r"[^\w\u4e00-\u9fa5.-]+", "_", os.path.splitext(fname)[0])
            base_out = "%s-%03d" % (idx, used)

            thumbs = {}
            for tier, size in SIZES.items():
                d = os.path.join(OUT_DIR, "缩略图", tier)
                os.makedirs(d, exist_ok=True)
                out = os.path.join(d, base_out + ".jpg")
                make_thumb(src, out, size)
                thumbs[tier] = os.path.relpath(out, ROOT).replace("\\", "/")

            entries.append({
                "id": base_out,
                "project": idx,
                "projectName": short,
                "module": module,
                "title": title,
                "file": fname,
                "full": rel,
                "thumb": thumbs,
                "w": Image.open(src).size[0],
                "h": Image.open(src).size[1],
            })
            used += 1
            print("  [%s] %s  ->  %s" % (idx, title, base_out))

    manifest = {
        "generated": "由 05-图鉴素材/生成缩略图.py 生成",
        "count": len(entries),
        "projects": [
            {"id": i, "name": s, "dir": d, "c1": c1, "c2": c2}
            for d, i, s, c1, c2 in PROJECTS
        ],
        "entries": entries,
    }
    path = os.path.join(OUT_DIR, "manifest.json")
    with open(path, "w", encoding="utf-8") as f:
        json.dump(manifest, f, ensure_ascii=False, indent=1)

    # 关键：双击打开时 fetch('manifest.json') 会被 file:// 的 CORS 挡住，
    # 所以额外产出一个 .js 数据文件，用 <script> 引入就没有任何限制。
    js_path = os.path.join(ROOT, "图鉴数据.js")
    with open(js_path, "w", encoding="utf-8") as f:
        f.write("/* 由 05-图鉴素材/生成缩略图.py 自动生成，请勿手改 */\n")
        f.write("/* 用 <script> 引入而不用 fetch，是为了让页面双击打开也能工作 */\n")
        f.write("window.GALLERY = ")
        json.dump(manifest, f, ensure_ascii=False, separators=(",", ":"))
        f.write(";\n")

    print("\n共 %d 张截图，manifest -> %s" % (len(entries), path))
    total = 0
    for base, _d, names in os.walk(os.path.join(OUT_DIR, "缩略图")):
        for n in names:
            total += os.path.getsize(os.path.join(base, n))
    print("缩略图总体积 %.1f MB" % (total / 1048576.0))


if __name__ == "__main__":
    main()