import './workspace.css';
import { lazy, Suspense, useEffect, useRef, useState, type ReactNode } from 'react';
import { App as AntApp, Avatar, Dropdown, Layout } from 'antd';
import {
  BarChartOutlined,
  BookOutlined,
  DashboardOutlined,
  CloseOutlined,
  FolderOpenOutlined,
  LockOutlined,
  LogoutOutlined,
  MenuFoldOutlined,
  MenuUnfoldOutlined,
  RightOutlined,
  RobotOutlined,
  TeamOutlined,
  UserSwitchOutlined,
} from '@ant-design/icons';
import { NavLink, Navigate, Outlet, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { useAuth, Landing, RequireRole } from './auth';
import { BrandMark, ContentSkeleton, IconButton, Pill, UiTooltip } from './ui';
import { BRAND } from './brand';
import { useFavicon } from './favicon';
import { ThemeControl } from './appearance';
import { AdminLogin, LoginChooser, StudentLogin, TeacherLogin } from './pages/Login';
import { ChangePasswordDialog } from './pages/teacher/ChangePassword';

const AdminTeachers = lazy(() => import('./pages/admin/Teachers').then((module) => ({ default: module.AdminTeachers })));
const AdminClasses = lazy(() => import('./pages/admin/Classes').then((module) => ({ default: module.AdminClasses })));
const AdminWorkbenchPage = lazy(() => import('./pages/admin/Workbench').then((module) => ({ default: module.AdminWorkbenchPage })));
const TeacherHome = lazy(() => import('./pages/teacher/Home').then((module) => ({ default: module.TeacherHome })));
const TeacherExam = lazy(() => import('./pages/teacher/ExamDetail').then((module) => ({ default: module.TeacherExam })));
const TeacherGrading = lazy(() => import('./pages/teacher/Grading').then((module) => ({ default: module.TeacherGrading })));
const TeacherSubmission = lazy(() => import('./pages/teacher/Submission').then((module) => ({ default: module.TeacherSubmission })));
const TeacherPapers = lazy(() => import('./pages/teacher/Papers').then((module) => ({ default: module.TeacherPapers })));
const TeacherPaperNew = lazy(() => import('./pages/teacher/PaperNew').then((module) => ({ default: module.TeacherPaperNew })));
const TeacherPaperEditor = lazy(() => import('./pages/teacher/PaperEditor').then((module) => ({ default: module.TeacherPaperEditor })));
const TeacherPaperPreviewPage = lazy(() => import('./pages/teacher/PaperPreview').then((module) => ({ default: module.TeacherPaperPreviewPage })));
const TeacherResources = lazy(() => import('./pages/teacher/Resources').then((module) => ({ default: module.TeacherResources })));
const TeacherAiSettings = lazy(() => import('./pages/teacher/AiSettings').then((module) => ({ default: module.TeacherAiSettings })));
const TeacherAnalytics = lazy(() => import('./pages/teacher/Analytics').then((module) => ({ default: module.TeacherAnalytics })));
const ClassManagement = lazy(() => import('./pages/ClassManagement').then((module) => ({ default: module.ClassManagement })));
const StudentHome = lazy(() => import('./pages/student/Home').then((module) => ({ default: module.StudentHome })));
const StudentExam = lazy(() => import('./pages/student/Exam').then((module) => ({ default: module.StudentExam })));
const StudentResult = lazy(() => import('./pages/student/Result').then((module) => ({ default: module.StudentResult })));

function RouteLoading() {
  return <ContentSkeleton className="page-shell" rows={8} />;
}

/** 页面级懒加载：工作台壳保持常驻，切换页面时只挂起内容区。 */
function LazyRoute({ children }: { children: ReactNode }) {
  return <Suspense fallback={<RouteLoading />}>{children}</Suspense>;
}

const TEACHER_NAV = [
  { to: '/teacher', end: true, label: '考试管理', icon: <DashboardOutlined /> },
  { to: '/teacher/papers', end: false, label: '试卷库', icon: <BookOutlined /> },
  { to: '/teacher/analytics', end: false, label: '学情看板', icon: <BarChartOutlined /> },
  { to: '/teacher/classes', end: false, label: '班级与学生', icon: <TeamOutlined /> },
  { to: '/teacher/resources', end: false, label: '教学资源', icon: <FolderOpenOutlined /> },
  { to: '/teacher/ai', end: false, label: 'AI 设置', icon: <RobotOutlined /> },
];

function teacherSection(pathname: string): string {
  if (pathname === '/teacher/papers/new') return '新增试卷';
  if (/^\/teacher\/papers\/\d+\/edit/.test(pathname)) return '编辑试卷';
  if (/^\/teacher\/papers\/\d+\/preview/.test(pathname)) return '预览试卷';
  if (pathname.startsWith('/teacher/papers')) return '试卷库';
  if (pathname.startsWith('/teacher/analytics')) return '学情看板';
  if (pathname.startsWith('/teacher/classes')) return '班级与学生';
  if (pathname.startsWith('/teacher/resources')) return '教学资源';
  if (pathname.startsWith('/teacher/ai')) return 'AI 设置';
  if (/^\/teacher\/exam\/\d+\/grading/.test(pathname)) return '批改与出分';
  if (/^\/teacher\/exam\/\d+/.test(pathname)) return '试卷详情';
  if (/^\/teacher\/submission\/\d+/.test(pathname)) return '单份批改';
  return '考试管理';
}

const ADMIN_NAV = [
  { to: '/admin', end: true, label: '工作台', icon: <DashboardOutlined /> },
  { to: '/admin/teachers', end: true, label: '教师账号', icon: <UserSwitchOutlined /> },
  { to: '/admin/classes', end: true, label: '班级与学生', icon: <TeamOutlined /> },
];

function UserMenu({ name, subtitle, onLogout, onChangePassword }: { name?: string; subtitle: string; onLogout: () => Promise<void>; onChangePassword?: () => void }) {
  const [open, setOpen] = useState(false);
  const { message } = AntApp.useApp();
  return (
    <Dropdown open={open} onOpenChange={setOpen} trigger={['click']} autoFocus menu={{
      items: [
        ...(onChangePassword ? [{ key: 'password', label: '修改密码', icon: <LockOutlined /> }] : []),
        { key: 'logout', label: '退出登录', icon: <LogoutOutlined />, danger: true },
      ],
      onClick: ({ key }) => {
        setOpen(false);
        if (key === 'password') onChangePassword?.();
        if (key === 'logout') {
          void onLogout().catch((error: unknown) => {
            void message.error(error instanceof Error ? error.message : '退出登录失败');
          });
        }
      },
    }}>
      <button type="button" className="user-trigger" aria-label={`${name ?? subtitle} · 账户菜单`} aria-haspopup="menu" aria-expanded={open}>
        <Avatar size={30} className="shell-avatar">{name?.slice(0, 1)}</Avatar>
        <span className="hidden min-w-0 text-left leading-tight sm:block">
          <span className="block max-w-36 truncate text-[12.5px] font-medium text-ui-primary" title={name}>{name}</span>
          <span className="block max-w-36 truncate text-[10.5px] text-ui-tertiary" title={subtitle}>{subtitle}</span>
        </span>
      </button>
    </Dropdown>
  );
}

function WorkspaceShell({ admin = false }: { admin?: boolean }) {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  useFavicon(admin ? 'purple' : 'blue');
  const [passwordOpen, setPasswordOpen] = useState(false);
  const [mobile, setMobile] = useState(() => matchMedia('(width < 992px)').matches);
  const [collapsed, setCollapsed] = useState(() => matchMedia('(width < 992px)').matches);
  const toggleRef = useRef<HTMLButtonElement | HTMLAnchorElement>(null);
  const siderRef = useRef<HTMLElement>(null);
  const navFirst = useRef<HTMLAnchorElement>(null);
  useEffect(() => {
    const query = matchMedia('(width < 992px)');
    const update = (event: MediaQueryListEvent) => {
      // If a resize hides focused sidebar content, hand focus back to its toggle.
      if (event.matches && siderRef.current?.contains(document.activeElement)) toggleRef.current?.focus();
      setMobile(event.matches);
      setCollapsed(event.matches);
    };
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, []);
  const overlayOpen = mobile && !collapsed;
  useEffect(() => {
    if (overlayOpen) navFirst.current?.focus({ preventScroll: true });
  }, [overlayOpen]);

  function closeOverlay() {
    if (!mobile) return;
    setCollapsed(true);
    requestAnimationFrame(() => toggleRef.current?.focus());
  }
  useEffect(() => {
    if (mobile) setCollapsed(true);
  }, [location.pathname, mobile]);

  const role = admin ? 'admin' : 'teacher';
  const section = admin
    ? (location.pathname.startsWith('/admin/teachers') ? '教师账号' : location.pathname.startsWith('/admin/classes') ? '班级与学生' : '工作台')
    : teacherSection(location.pathname);
  const navigation = admin ? ADMIN_NAV : TEACHER_NAV;
  const workplace = admin ? '管理员工作台' : '教师工作台';

  async function signOut() {
    await logout();
    navigate(`/${role}/login`, { replace: true });
  }

  return (
    <div className={`app-frame workspace-${role}${mobile ? ' is-mobile' : ''}`} onKeyDown={(event) => {
      if (overlayOpen && event.key === 'Escape') {
        event.stopPropagation();
        closeOverlay();
      }
    }}>
      {overlayOpen ? <div className="sider-backdrop" aria-hidden="true" onClick={closeOverlay} /> : null}
      <aside id="workspace-sidebar" ref={siderRef} className={`app-sider${collapsed ? ' is-collapsed' : ''}`} inert={mobile && collapsed} aria-label="工作台导航">
        <div className="flex h-full flex-col">
          {mobile ? <IconButton className="sider-close" icon={<CloseOutlined />} label="收起导航" onClick={closeOverlay} /> : null}
          <NavLink ref={navFirst} to={`/${role}`} className="sider-brand flex items-center gap-3" aria-label={`${BRAND.name} · ${workplace}`} onClick={closeOverlay}>
            <BrandMark size={38} tone={admin ? 'purple' : 'blue'} />
            <div className="sider-brand-copy">
              <div className="sider-brand-name">{BRAND.name}</div>
              <div className="sider-brand-sub">{admin ? 'Admin Console' : 'Teacher Console'}</div>
            </div>
          </NavLink>
          <div className="sider-section-label">{admin ? '系统管理' : '教学工作台'}</div>
          <nav className="sider-nav" aria-label="主要导航">
            {navigation.map((item) => {
              const onTeacherExam = item.to === '/teacher' && !['试卷库', '新增试卷', '编辑试卷', '预览试卷', '学情看板', '班级与学生', '教学资源', 'AI 设置'].includes(section);
              return (
                <UiTooltip key={item.to} title={!mobile && collapsed ? item.label : null} placement="right">
                  <NavLink to={item.to} end={item.end} aria-label={item.label} onClick={closeOverlay}
                    aria-current={onTeacherExam ? 'location' : undefined}
                    className={({ isActive }) => `sider-nav-item${isActive || onTeacherExam ? ' is-active' : ''}`}>
                    <span className="sider-nav-icon" aria-hidden="true">{item.icon}</span>
                    <span className="sider-nav-label">{item.label}</span>
                  </NavLink>
                </UiTooltip>
              );
            })}
          </nav>
          <div className="flex-1" />
          <div className="sider-footer"><div className="px-1 text-[10.5px] tracking-wide text-ui-tertiary">{admin ? 'v0.7 · 管理员工作台' : 'v0.7 · 局域网版'}</div></div>
        </div>
      </aside>
      <Layout className="app-main" inert={overlayOpen}>
        <Layout.Header className="app-topbar">
          <IconButton ref={toggleRef} className="menu-toggle" icon={collapsed ? <MenuUnfoldOutlined /> : <MenuFoldOutlined />}
            label={collapsed ? '展开导航' : '收起导航'} aria-expanded={!collapsed} aria-controls="workspace-sidebar" onClick={() => setCollapsed((value) => !value)} />
          <div className="topbar-crumb">
            <span className="hidden sm:inline">{workplace}</span>
            <RightOutlined className="topbar-sep hidden text-[9px] sm:inline" />
            <strong>{section}</strong>
          </div>
          <div className="ml-auto flex items-center gap-2 sm:gap-3">
            <ThemeControl />
            <UserMenu name={admin ? 'Admin' : user?.name} subtitle={admin ? '管理员' : '教师'} onLogout={signOut} onChangePassword={() => setPasswordOpen(true)} />
          </div>
        </Layout.Header>
        <Layout.Content className={admin ? undefined : 'teacher-workspace-content'}><Outlet /></Layout.Content>
        {passwordOpen ? <ChangePasswordDialog onClose={() => setPasswordOpen(false)} /> : null}
      </Layout>
    </div>
  );
}

function AdminShell() { return <WorkspaceShell admin />; }
function TeacherShell() { return <WorkspaceShell />; }

function StudentShell() {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  useFavicon('green');

  async function signOut() {
    await logout();
    navigate('/student/login', { replace: true });
  }

  return (
    <Layout className="min-h-dvh">
      <Layout.Header className="app-topbar sticky top-0 z-30">
        <NavLink to="/student" className="flex items-center gap-2.5">
          <BrandMark size={32} tone="green" />
          <span className="text-[15.5px] font-semibold text-ui-accent">{BRAND.name}</span>
          <span className="hidden text-[11.5px] text-ui-tertiary sm:inline">学生工作台</span>
        </NavLink>
        <div className="ml-3 hidden h-5 w-px bg-ui-line sm:block" />
        <NavLink to="/student" className={({ isActive }) => `hidden rounded-lg px-3 py-1.5 text-[12.5px] sm:block ${isActive ? 'bg-ui-accent-selected font-medium text-ui-accent' : 'text-ui-secondary hover:bg-ui-hover'}`}>
          我的考试
        </NavLink>
        <div className="ml-auto flex min-w-0 items-center gap-2.5">
          {user?.className ? <span className="hidden max-w-36 sm:inline-flex"><Pill tone="gray"><span className="truncate" title={user.className}>{user.className}</span></Pill></span> : null}
          <span className="hidden max-w-36 truncate text-right text-[11.5px] leading-tight text-ui-tertiary md:block" title={user?.studentNo ?? undefined}>
            学号 {user?.studentNo ?? '—'}
          </span>
          <ThemeControl />
          <UserMenu name={user?.name} subtitle={user?.className ?? '学生'} onLogout={signOut} />
        </div>
      </Layout.Header>
      <Layout.Content className="min-w-0"><Outlet /></Layout.Content>
    </Layout>
  );
}

export function App() {
  return (
    <>
      <Routes>
        <Route path="/" element={<Landing />} />
        <Route path="/login" element={<LoginChooser />} />
        <Route path="/admin/login" element={<AdminLogin />} />
        <Route path="/teacher/login" element={<TeacherLogin />} />
        <Route path="/student/login" element={<StudentLogin />} />

        <Route
          path="/admin"
          element={
            <RequireRole role="admin">
              <AdminShell />
            </RequireRole>
          }
        >
          <Route index element={<LazyRoute><AdminWorkbenchPage /></LazyRoute>} />
          <Route path="teachers" element={<LazyRoute><AdminTeachers /></LazyRoute>} />
          <Route path="classes" element={<LazyRoute><AdminClasses /></LazyRoute>} />
        </Route>

        <Route
          path="/teacher"
          element={
            <RequireRole role="teacher">
              <TeacherShell />
            </RequireRole>
          }
        >
          <Route index element={<LazyRoute><TeacherHome /></LazyRoute>} />
          <Route path="analytics" element={<LazyRoute><TeacherAnalytics /></LazyRoute>} />
          <Route path="classes" element={<LazyRoute><ClassManagement /></LazyRoute>} />
          <Route path="papers" element={<LazyRoute><TeacherPapers /></LazyRoute>} />
          <Route path="papers/new" element={<LazyRoute><TeacherPaperNew /></LazyRoute>} />
          <Route path="papers/:id/edit" element={<LazyRoute><TeacherPaperEditor /></LazyRoute>} />
          <Route path="papers/:id/preview" element={<LazyRoute><TeacherPaperPreviewPage /></LazyRoute>} />
          <Route path="resources" element={<LazyRoute><TeacherResources /></LazyRoute>} />
          <Route path="ai" element={<LazyRoute><TeacherAiSettings /></LazyRoute>} />
          <Route path="exam/:id" element={<LazyRoute><TeacherExam /></LazyRoute>} />
          <Route path="exam/:id/grading" element={<LazyRoute><TeacherGrading /></LazyRoute>} />
          <Route path="submission/:id" element={<LazyRoute><TeacherSubmission /></LazyRoute>} />
        </Route>

        <Route
          path="/student"
          element={
            <RequireRole role="student">
              <StudentShell />
            </RequireRole>
          }
        >
          <Route index element={<LazyRoute><StudentHome /></LazyRoute>} />
          <Route path="exam/:id" element={<LazyRoute><StudentExam /></LazyRoute>} />
          <Route path="result/:id" element={<LazyRoute><StudentResult /></LazyRoute>} />
        </Route>

        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </>
  );
}
