import { Component, h } from '@stencil/core';
@Component({ tag: 'p-child', styles: 'p-parent{color:red}', shadow: true })
export class PChild {
  render() {
    return <span>child</span>;
  }
}
