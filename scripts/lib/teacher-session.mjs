// 测试脚本专用：先以管理员身份准备一个固定的演示教师，再用该教师登录。
// 演示教师：13800000000 / 13800000000（每次运行都会重置为手机号密码）。
// 新版本不再内置演示班级/学生，所以测试脚本在这里显式导入一份演示名册。
const ADMIN = { username: 'admin', password: 'yby19980523' };
const DEMO_TEACHER = { name: '演示教师', phone: '13800000000' };

const DEMO_CLASSES = ['高一(1)班', '高一(2)班', '高一(3)班'];
const DEMO_NAMES = [
  '李子涵', '王梓萱', '张浩宇', '刘欣怡', '陈思远', '杨雨桐',
  '赵明轩', '黄语晨', '周书航', '吴静怡', '徐嘉懿', '孙铭泽',
  '马若彤', '朱一诺', '胡佳琪', '郭子墨', '何雨欣', '高梓豪',
  '林诗涵', '罗逸辰', '郑清越', '谢子涵', '韩思齐', '曹嘉宁',
  '许文博', '邓雅雯', '冯绍辉', '曾令仪', '彭宇轩', '蒋雨薇',
  '蔡子昂', '潘安琪', '田睿哲', '董欣妍', '苏浩然', '卢佳怡',
];

async function apiCall(base, cookieRef, method, url, body, extraHeaders = {}) {
  const headers = { ...extraHeaders };
  if (cookieRef.value) headers.cookie = cookieRef.value;
  let payload;
  if (body instanceof FormData) {
    payload = body;
  } else if (body !== undefined) {
    headers['content-type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  const res = await fetch(`${base}/api${url}`, { method, headers, body: payload });
  for (const item of res.headers.getSetCookie?.() ?? []) {
    if (item.startsWith('sid=')) cookieRef.value = item.split(';')[0];
  }
  const text = await res.text();
  let json;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = text;
  }
  if (!res.ok) {
    const error = new Error(`${method} ${url} → ${res.status} ${text}`);
    error.status = res.status;
    throw error;
  }
  return json;
}

function demoRosterCsv() {
  const rows = DEMO_NAMES.map((name, index) => {
    const className = DEMO_CLASSES[Math.floor(index / 12)];
    const studentNo = String(20250301 + index);
    return `${className},${name},${studentNo}`;
  });
  return `\ufeff班级,姓名,学号\n${rows.join('\n')}\n`;
}

async function ensureDemoRoster(base, teacherCookie) {
  const call = (method, url, body, extraHeaders) => apiCall(base, teacherCookie, method, url, body, extraHeaders);
  const overview = await call('GET', '/teacher/classes/overview');
  if (overview.totalStudents > 0) return;

  const makeForm = () => {
    const form = new FormData();
    form.append('file', new Blob([demoRosterCsv()], { type: 'text/csv' }), 'demo-roster.csv');
    return form;
  };
  const preview = await call('POST', '/teacher/students/import/preview', makeForm());
  if (!preview.ok) throw new Error(`演示名册预检失败：${JSON.stringify(preview.errors)}`);
  await call('POST', '/teacher/students/import', makeForm(), { 'x-roster-preview': preview.previewToken });
}

/**
 * @param {string} base 服务地址，如 http://127.0.0.1:8787
 * @returns {Promise<{ phone: string, password: string, id: number, name: string }>}
 */
export async function ensureDemoTeacher(base) {
  const cookieRef = { value: '' };
  const call = (method, url, body) => apiCall(base, cookieRef, method, url, body);

  await call('POST', '/auth/admin/login', ADMIN);
  const overview = await call('GET', '/admin/overview');
  let teacher = overview.teachers.find((item) => item.phone === DEMO_TEACHER.phone);
  if (!teacher) {
    teacher = await call('POST', '/admin/teachers', DEMO_TEACHER);
  }
  if (!teacher.isActive) {
    teacher = await call('PATCH', `/admin/teachers/${teacher.id}`, { isActive: true });
  }
  await call('POST', `/admin/teachers/${teacher.id}/reset-password`);

  // 登录教师并确保有一份演示名册；没有学生的空库无法发布/作答。
  const teacherCookie = { value: '' };
  await apiCall(base, teacherCookie, 'POST', '/auth/teacher/login', {
    username: DEMO_TEACHER.phone,
    password: DEMO_TEACHER.phone,
  });
  await ensureDemoRoster(base, teacherCookie);

  return {
    id: teacher.id,
    name: teacher.name,
    phone: DEMO_TEACHER.phone,
    password: DEMO_TEACHER.phone,
  };
}
