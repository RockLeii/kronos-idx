import { Component } from 'preact';

export class ErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { failed: false };
  }
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidUpdate(prev) {
    if (this.state.failed && prev.resetKey !== this.props.resetKey) {
      this.setState({ failed: false });
    }
  }
  render(props, state) {
    if (!state.failed) return props.children;
    if (props.row) {
      return <tr><td colSpan={9} class="left">{props.label}: tidak bisa ditampilkan.</td></tr>;
    }
    return (
      <div class="empty-state" role="alert">
        <p>{props.label || 'Bagian ini gagal ditampilkan.'}</p>
        <button class="reset-btn" onClick={() => this.setState({ failed: false })}>Coba lagi</button>
      </div>
    );
  }
}
