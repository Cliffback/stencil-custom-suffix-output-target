import { Component, h } from '@stencil/core';
@Component({ tag: 'p-parent', styles: 'p-child{color:red}', shadow: true })
export class PParent {
  render() {
    return <p-child></p-child>;
  }
}
