import { Component, type ErrorInfo, type ReactNode } from 'react';
import { CircleAlert, RotateCcw } from 'lucide-react';
import { errorMessage } from '../lib/format';

export class AppErrorBoundary extends Component<
  { children: ReactNode },
  { error?: Error; busy?: boolean; failure?: string }
> {
  state: { error?: Error; busy?: boolean; failure?: string } = {};
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('Workbench renderer crashed', error, info.componentStack);
  }
  async reload() {
    if (this.state.busy) return;
    this.setState({ busy: true, failure: undefined });
    try {
      await window.workbench.backupDrafts();
      window.location.reload();
    } catch (cause) {
      this.setState({ busy: false, failure: '未能保存恢复副本，界面暂未重载。' + errorMessage(cause) });
    }
  }
  render() {
    if (!this.state.error) return this.props.children;
    return (
      <main className="fatal-screen">
        <section>
          <CircleAlert size={34} />
          <span className="eyebrow">界面遇到问题</span>
          <h1>重新打开写作界面</h1>
          <p>
            重载前会为工作台收到的未保存文字留一份本地副本。回来后请核对最后几句和保存状态，也可以查看历史版本。
          </p>
          <details>
            <summary>查看错误信息</summary>
            <pre>{errorMessage(this.state.error)}</pre>
          </details>
          {this.state.failure && <p role="alert">{this.state.failure}</p>}
          <button disabled={this.state.busy} onClick={() => void this.reload()}>
            <RotateCcw size={16} />
            {this.state.busy ? '正在保留文字…' : '保留草稿并重新打开'}
          </button>
        </section>
      </main>
    );
  }
}

export function BridgeMissing() {
  return (
    <main className="fatal-screen">
      <section>
        <CircleAlert size={34} />
        <span className="eyebrow">连接中断</span>
        <h1>暂时无法访问本机作品</h1>
        <p>请先重试。如果仍无法连接，请退出后重新打开叙舟。若问题反复出现，请检查安装是否完整。</p>
        <button onClick={() => window.location.reload()}>
          <RotateCcw size={16} />
          重新连接
        </button>
      </section>
    </main>
  );
}
