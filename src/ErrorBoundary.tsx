import { Component, type ErrorInfo, type ReactNode } from 'react';

interface State {
  error: Error | null;
}

/** 顶层错误边界：页面渲染异常时给出可恢复提示，而不是留下空白页。 */
export class ErrorBoundary extends Component<{ children: ReactNode }, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('[ui] render failed:', error, info.componentStack);
  }

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div style={{ minHeight: '100vh', display: 'grid', placeItems: 'center', padding: 24, fontFamily: 'system-ui, sans-serif' }}>
        <div style={{ maxWidth: 520, textAlign: 'center' }}>
          <h1 style={{ fontSize: 22, marginBottom: 10 }}>页面加载失败</h1>
          <p style={{ color: '#666', lineHeight: 1.7, marginBottom: 20 }}>
            页面渲染时遇到异常。已保存的考试和答题数据不会因此丢失，请重新加载；如果反复出现，请联系管理员。
          </p>
          <button type="button" onClick={() => window.location.reload()} style={{ padding: '9px 18px', cursor: 'pointer' }}>
            重新加载
          </button>
        </div>
      </div>
    );
  }
}
